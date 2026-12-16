/*
 * james_bridge_pi — minimal loopback-only HTTP/1.1 server.
 * Copyright (C) 2026 Rumbline. GPL-2.0-or-later, see ../LICENSE.
 */
#include "http_server.h"

#include <arpa/inet.h>
#include <netinet/in.h>
#include <netinet/tcp.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/time.h>
#include <unistd.h>

#include <cctype>
#include <chrono>
#include <cstring>
#include <fstream>

namespace jb {

namespace {
constexpr size_t kMaxHeader = 16 * 1024;
constexpr size_t kMaxBody = 4 * 1024 * 1024;
constexpr int kMaxConnections = 8;

const char *Reason(int s) {
  switch (s) {
    case 200: return "OK";
    case 400: return "Bad Request";
    case 401: return "Unauthorized";
    case 404: return "Not Found";
    case 405: return "Method Not Allowed";
    case 409: return "Conflict";
    case 413: return "Payload Too Large";
    case 503: return "Service Unavailable";
    default: return "Error";
  }
}

int Hex(char c) {
  if (c >= '0' && c <= '9') return c - '0';
  if (c >= 'a' && c <= 'f') return c - 'a' + 10;
  if (c >= 'A' && c <= 'F') return c - 'A' + 10;
  return -1;
}

std::string Decode(const std::string &s) {
  std::string o;
  for (size_t i = 0; i < s.size(); i++) {
    if (s[i] == '+') {
      o.push_back(' ');
    } else if (s[i] == '%' && i + 2 < s.size() && Hex(s[i + 1]) >= 0 && Hex(s[i + 2]) >= 0) {
      o.push_back(static_cast<char>(Hex(s[i + 1]) * 16 + Hex(s[i + 2])));
      i += 2;
    } else {
      o.push_back(s[i]);
    }
  }
  return o;
}

bool SendAll(int fd, const char *data, size_t len) {
  while (len > 0) {
    ssize_t n = send(fd, data, len, MSG_NOSIGNAL);
    if (n <= 0) return false;
    data += n;
    len -= static_cast<size_t>(n);
  }
  return true;
}
}  // namespace

std::multimap<std::string, std::string> ParseForm(const std::string &s) {
  std::multimap<std::string, std::string> out;
  size_t start = 0;
  while (start <= s.size()) {
    size_t amp = s.find('&', start);
    std::string part = s.substr(start, amp == std::string::npos ? std::string::npos : amp - start);
    if (!part.empty()) {
      size_t eq = part.find('=');
      if (eq == std::string::npos)
        out.emplace(Decode(part), "");
      else
        out.emplace(Decode(part.substr(0, eq)), Decode(part.substr(eq + 1)));
    }
    if (amp == std::string::npos) break;
    start = amp + 1;
  }
  return out;
}

std::string HttpRequest::Param(const std::string &k, const std::string &def) const {
  auto it = query.find(k);
  return it == query.end() ? def : it->second;
}

std::vector<std::string> HttpRequest::Params(const std::string &k) const {
  std::vector<std::string> v;
  auto r = query.equal_range(k);
  for (auto it = r.first; it != r.second; ++it) v.push_back(it->second);
  return v;
}

HttpServer::HttpServer(int port, HttpHandler handler) : m_port(port), m_handler(std::move(handler)) {}

HttpServer::~HttpServer() { Stop(); }

std::string HttpServer::Start() {
  m_listen_fd = socket(AF_INET, SOCK_STREAM | SOCK_CLOEXEC, 0);
  if (m_listen_fd < 0) return std::string("socket: ") + strerror(errno);
  int one = 1;
  setsockopt(m_listen_fd, SOL_SOCKET, SO_REUSEADDR, &one, sizeof one);
  sockaddr_in addr{};
  addr.sin_family = AF_INET;
  addr.sin_port = htons(static_cast<uint16_t>(m_port));
  addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);  // loopback only, never configurable
  if (bind(m_listen_fd, reinterpret_cast<sockaddr *>(&addr), sizeof addr) != 0) {
    std::string e = std::string("bind 127.0.0.1:") + std::to_string(m_port) + ": " + strerror(errno);
    close(m_listen_fd);
    m_listen_fd = -1;
    return e;
  }
  if (listen(m_listen_fd, 16) != 0) {
    std::string e = std::string("listen: ") + strerror(errno);
    close(m_listen_fd);
    m_listen_fd = -1;
    return e;
  }
  m_running = true;
  m_thread = std::thread([this] { AcceptLoop(); });
  return "";
}

void HttpServer::Stop() {
  if (!m_running.exchange(false)) return;
  if (m_listen_fd >= 0) {
    shutdown(m_listen_fd, SHUT_RDWR);
    close(m_listen_fd);
    m_listen_fd = -1;
  }
  if (m_thread.joinable()) m_thread.join();
  // Give in-flight requests (e.g. a long poll that has been woken) a moment.
  for (int i = 0; i < 50 && m_active.load() > 0; i++) std::this_thread::sleep_for(std::chrono::milliseconds(100));
}

void HttpServer::AcceptLoop() {
  while (m_running) {
    sockaddr_in peer{};
    socklen_t len = sizeof peer;
    int fd = accept4(m_listen_fd, reinterpret_cast<sockaddr *>(&peer), &len, SOCK_CLOEXEC);
    if (fd < 0) {
      if (!m_running) break;
      std::this_thread::sleep_for(std::chrono::milliseconds(50));
      continue;
    }
    if (m_active.load() >= kMaxConnections) {
      static const char busy[] = "HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
      SendAll(fd, busy, sizeof busy - 1);
      close(fd);
      continue;
    }
    m_active++;
    std::thread([this, fd] {
      Serve(fd);
      close(fd);
      m_active--;
    }).detach();
  }
}

void HttpServer::Serve(int fd) {
  timeval tv{10, 0};
  setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof tv);
  setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &tv, sizeof tv);

  std::string buf;
  char chunk[4096];
  size_t header_end = std::string::npos;
  while ((header_end = buf.find("\r\n\r\n")) == std::string::npos) {
    if (buf.size() > kMaxHeader) return;
    ssize_t n = recv(fd, chunk, sizeof chunk, 0);
    if (n <= 0) return;
    buf.append(chunk, static_cast<size_t>(n));
  }

  HttpRequest req;
  HttpResponse res;
  std::string head = buf.substr(0, header_end);
  std::string rest = buf.substr(header_end + 4);
  size_t line_end = head.find("\r\n");
  std::string request_line = head.substr(0, line_end);
  size_t sp1 = request_line.find(' ');
  size_t sp2 = request_line.find(' ', sp1 + 1);
  bool ok = sp1 != std::string::npos && sp2 != std::string::npos;
  if (ok) {
    req.method = request_line.substr(0, sp1);
    std::string target = request_line.substr(sp1 + 1, sp2 - sp1 - 1);
    size_t qm = target.find('?');
    req.path = target.substr(0, qm);
    if (qm != std::string::npos) req.query = ParseForm(target.substr(qm + 1));
    size_t pos = line_end == std::string::npos ? head.size() : line_end + 2;
    while (pos < head.size()) {
      size_t e = head.find("\r\n", pos);
      std::string line = head.substr(pos, e == std::string::npos ? std::string::npos : e - pos);
      size_t colon = line.find(':');
      if (colon != std::string::npos) {
        std::string name = line.substr(0, colon);
        for (auto &c : name) c = static_cast<char>(std::tolower(static_cast<unsigned char>(c)));
        std::string value = line.substr(colon + 1);
        while (!value.empty() && value.front() == ' ') value.erase(0, 1);
        req.headers[name] = value;
      }
      if (e == std::string::npos) break;
      pos = e + 2;
    }
    size_t content_length = 0;
    auto cl = req.headers.find("content-length");
    if (cl != req.headers.end()) content_length = static_cast<size_t>(std::strtoull(cl->second.c_str(), nullptr, 10));
    if (req.headers.count("transfer-encoding")) {
      res.status = 400;
      res.body = "{\"error\":\"chunked_not_supported\"}";
      ok = false;
    } else if (content_length > kMaxBody) {
      res.status = 413;
      res.body = "{\"error\":\"too_large\"}";
      ok = false;
    } else {
      req.body = rest;
      while (req.body.size() < content_length) {
        ssize_t n = recv(fd, chunk, sizeof chunk, 0);
        if (n <= 0) return;
        req.body.append(chunk, static_cast<size_t>(n));
      }
      req.body.resize(content_length);
      // Form fields of a POST are parameters too (query string wins on duplicates of single values).
      auto ct = req.headers.find("content-type");
      if (ct != req.headers.end() && ct->second.rfind("application/x-www-form-urlencoded", 0) == 0) {
        for (auto &kv : ParseForm(req.body)) req.query.insert(kv);
      }
    }
  } else {
    res.status = 400;
    res.body = "{\"error\":\"bad_request\"}";
  }

  if (ok) {
    try {
      res = m_handler(req);
    } catch (const std::exception &e) {
      res = HttpResponse{};
      res.status = 500;
      res.body = "{\"error\":\"internal_error\"}";
    }
  }

  std::string body;
  size_t length = res.body.size();
  std::ifstream file;
  if (!res.filePath.empty()) {
    file.open(res.filePath, std::ios::binary);
    struct stat st {};
    if (!file || stat(res.filePath.c_str(), &st) != 0) {
      res.status = 404;
      res.contentType = "application/json; charset=utf-8";
      res.body = "{\"error\":\"not_found\"}";
      res.filePath.clear();
      length = res.body.size();
    } else {
      length = static_cast<size_t>(st.st_size);
    }
  }
  std::string header = "HTTP/1.1 " + std::to_string(res.status) + " " + Reason(res.status) +
                       "\r\nContent-Type: " + res.contentType + "\r\nContent-Length: " + std::to_string(length) +
                       "\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n";
  if (!SendAll(fd, header.data(), header.size())) return;
  if (req.method == "HEAD") return;
  if (res.filePath.empty()) {
    SendAll(fd, res.body.data(), res.body.size());
  } else {
    while (file) {
      file.read(chunk, sizeof chunk);
      std::streamsize n = file.gcount();
      if (n <= 0 || !SendAll(fd, chunk, static_cast<size_t>(n))) break;
    }
  }
}

}  // namespace jb
