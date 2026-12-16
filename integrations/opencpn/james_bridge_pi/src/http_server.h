/*
 * james_bridge_pi — minimal loopback-only HTTP/1.1 server.
 * Copyright (C) 2026 Rumbline. GPL-2.0-or-later, see ../LICENSE.
 *
 * Deliberately small: binds 127.0.0.1 only, one short-lived connection per
 * request (Connection: close), bounded header and body sizes, bounded number of
 * concurrent connections, Bearer token checked by the handler.
 */
#pragma once

#include <atomic>
#include <functional>
#include <map>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

namespace jb {

struct HttpRequest {
  std::string method;
  std::string path;                            // without query
  std::multimap<std::string, std::string> query;  // decoded
  std::map<std::string, std::string> headers;  // lower-case names
  std::string body;
  std::string Param(const std::string &k, const std::string &def = "") const;
  std::vector<std::string> Params(const std::string &k) const;
};

struct HttpResponse {
  int status = 200;
  std::string contentType = "application/json; charset=utf-8";
  std::string body;
  /** When set, the file at this path is streamed instead of body. */
  std::string filePath;
};

using HttpHandler = std::function<HttpResponse(const HttpRequest &)>;

/** application/x-www-form-urlencoded / query string decoding. */
std::multimap<std::string, std::string> ParseForm(const std::string &s);

class HttpServer {
public:
  HttpServer(int port, HttpHandler handler);
  ~HttpServer();
  /** Returns an empty string on success, else an error description. */
  std::string Start();
  void Stop();
  int Port() const { return m_port; }

private:
  void AcceptLoop();
  void Serve(int fd);

  int m_port;
  HttpHandler m_handler;
  int m_listen_fd = -1;
  std::atomic<bool> m_running{false};
  std::atomic<int> m_active{0};
  std::thread m_thread;
};

}  // namespace jb
