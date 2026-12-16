/*
 * james_bridge_pi — see james_bridge_pi.h for the purpose and safety boundaries.
 * Copyright (C) 2026 Rumbline. GPL-2.0-or-later, see ../LICENSE.
 */
#include "james_bridge_pi.h"

#include <dirent.h>
#include <sys/stat.h>

#include <wx/dialog.h>
#include <wx/fileconf.h>
#include <wx/filename.h>
#include <wx/intl.h>

#include <chrono>
#include <cmath>
#include <cstdlib>
#include <fstream>
#include <future>
#include <random>
#include <set>
#include <sstream>

#include "json_util.h"

using jb::B;
using jb::HttpRequest;
using jb::HttpResponse;
using jb::N;
using jb::Q;

extern "C" DECL_EXP opencpn_plugin *create_pi(void *ppimgr) { return new james_bridge_pi(ppimgr); }
extern "C" DECL_EXP void destroy_pi(opencpn_plugin *p) { delete p; }

namespace {

long long NowMs() {
  return std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::system_clock::now().time_since_epoch()).count();
}

std::string RandomHex(size_t bytes) {
  std::string out;
  std::ifstream ur("/dev/urandom", std::ios::binary);
  static const char *hex = "0123456789abcdef";
  for (size_t i = 0; i < bytes; i++) {
    unsigned char c = 0;
    if (ur) ur.read(reinterpret_cast<char *>(&c), 1);
    if (!ur) c = static_cast<unsigned char>(std::random_device{}() & 0xff);
    out.push_back(hex[c >> 4]);
    out.push_back(hex[c & 15]);
  }
  return out;
}

bool ConstantTimeEquals(const std::string &a, const std::string &b) {
  if (a.size() != b.size()) return false;
  unsigned char d = 0;
  for (size_t i = 0; i < a.size(); i++) d |= static_cast<unsigned char>(a[i] ^ b[i]);
  return d == 0;
}

std::string U8(const wxString &s) { return std::string(s.ToUTF8().data()); }

HttpResponse Json(int status, const std::string &body) {
  HttpResponse r;
  r.status = status;
  r.body = body;
  return r;
}

HttpResponse Error(int status, const std::string &code, const std::string &message) {
  return Json(status, "{\"error\":" + Q(code) + ",\"message\":" + Q(message) + "}");
}

bool ParseDouble(const std::string &s, double &out) {
  if (s.empty()) return false;
  char *end = nullptr;
  out = std::strtod(s.c_str(), &end);
  return end && *end == '\0' && std::isfinite(out);
}

/** Plain file name: no path separators, no "..", no leading dot, bounded length. */
bool SafeName(const std::string &n) {
  if (n.empty() || n.size() > 200 || n[0] == '.') return false;
  for (char c : n)
    if (c == '/' || c == '\\' || c == '\0') return false;
  return n.find("..") == std::string::npos;
}

std::string Lower(std::string s) {
  for (auto &c : s) c = static_cast<char>(std::tolower(static_cast<unsigned char>(c)));
  return s;
}

bool HasSuffix(const std::string &s, const std::string &suffix) {
  return s.size() >= suffix.size() && s.compare(s.size() - suffix.size(), suffix.size(), suffix) == 0;
}

/** Titles of dialogs the bridge may show/raise, if they already exist. */
const std::vector<std::pair<std::string, std::vector<std::pair<std::string, std::string>>>> &WindowAllowlist() {
  // name -> [(title, gettext domain)]
  static const std::vector<std::pair<std::string, std::vector<std::pair<std::string, std::string>>>> list = {
      {"weather_routing", {{"Weather Routing", "opencpn-weather_routing_pi"}}},
      {"grib", {{"GRIB Display Control", "opencpn-grib_pi"}}},
      {"route_manager", {{"Route & Mark Manager", "opencpn"}}},
  };
  return list;
}

wxTopLevelWindow *FindAllowlistedWindow(const std::string &name) {
  for (const auto &entry : WindowAllowlist()) {
    if (entry.first != name) continue;
    std::set<wxString> titles;
    for (const auto &t : entry.second) {
      wxString raw = wxString::FromUTF8(t.first.c_str());
      titles.insert(raw);
      titles.insert(wxGetTranslation(raw));
      titles.insert(wxGetTranslation(raw, wxString::FromUTF8(t.second.c_str())));
    }
    for (wxWindowList::compatibility_iterator node = wxTopLevelWindows.GetFirst(); node; node = node->GetNext()) {
      auto *tlw = wxDynamicCast(node->GetData(), wxTopLevelWindow);
      if (tlw && !tlw->IsBeingDeleted() && titles.count(tlw->GetTitle())) return tlw;
    }
  }
  return nullptr;
}

wxDialog *OpenModalDialog() {
  for (wxWindowList::compatibility_iterator node = wxTopLevelWindows.GetFirst(); node; node = node->GetNext()) {
    auto *dlg = wxDynamicCast(node->GetData(), wxDialog);
    if (dlg && dlg->IsShown() && dlg->IsModal()) return dlg;
  }
  return nullptr;
}

bool CanvasHasKeyboardFocus() {
  wxWindow *focus = wxWindow::FindFocus();
  if (!focus) return false;
  int n = GetCanvasCount();
  for (wxWindow *w = focus; w; w = w->GetParent()) {
    for (int i = 0; i < n; i++)
      if (w == GetCanvasByIndex(i)) return true;
  }
  return false;
}

void FreeRouteEx(std::unique_ptr<PlugIn_Route_Ex> &r) {
  // OpenCPN 5.8's ~PlugIn_Route_Ex does not delete the waypoint copies that
  // GetRouteEx_Plugin allocated; free them here.
  if (r && r->pWaypointList) {
    r->pWaypointList->DeleteContents(true);
    r->pWaypointList->Clear();
  }
}

}  // namespace

james_bridge_pi::james_bridge_pi(void *ppimgr)
    : opencpn_plugin_121(ppimgr), m_alive(std::make_shared<std::atomic<bool>>(false)), m_bitmap(32, 32) {}

james_bridge_pi::~james_bridge_pi() { DeInit(); }

int james_bridge_pi::Init(void) {
  m_started_at = NowMs();
  m_instance = RandomHex(8);
  m_vp.bValid = false;
  m_data_dir = U8(*GetpPrivateApplicationDataLocation()) + "/plugins/james_bridge";
  wxFileName::Mkdir(wxString::FromUTF8(m_data_dir.c_str()), 0700, wxPATH_MKDIR_FULL);

  // Token: created once with mode 0600; James reads it at install time.
  std::string token_file = m_data_dir + "/token";
  std::ifstream in(token_file);
  if (in) std::getline(in, m_token);
  while (!m_token.empty() && (m_token.back() == '\n' || m_token.back() == '\r' || m_token.back() == ' ')) m_token.pop_back();
  if (m_token.size() < 32) {
    m_token = RandomHex(32);
    std::ofstream out(token_file, std::ios::trunc);
    out << m_token << "\n";
    out.close();
    chmod(token_file.c_str(), 0600);
  }

  // Port: JAMES_BRIDGE_PORT, else <data dir>/port, else 8091.
  m_port = 8091;
  std::string port_text;
  if (const char *env = std::getenv("JAMES_BRIDGE_PORT")) port_text = env;
  if (port_text.empty()) {
    std::ifstream pf(m_data_dir + "/port");
    if (pf) std::getline(pf, port_text);
  }
  if (!port_text.empty()) {
    int p = std::atoi(port_text.c_str());
    if (p > 1024 && p < 65536) m_port = p;
  }

  // OpenCPN 5.14+ host API (route creation, activation, follow mode).
  m_host_api = std::shared_ptr<HostApi>(GetHostApi().release());
  if (!Api()) wxLogMessage("james_bridge_pi: OpenCPN host API 1.21 not available; route commands disabled");

  *m_alive = true;
  m_server = std::make_unique<jb::HttpServer>(m_port, [this](const HttpRequest &r) { return Handle(r); });
  m_server_error = m_server->Start();
  if (m_server_error.empty())
    wxLogMessage("james_bridge_pi %s: listening on 127.0.0.1:%d", JAMES_BRIDGE_VERSION, m_port);
  else
    wxLogMessage("james_bridge_pi %s: could not start: %s", JAMES_BRIDGE_VERSION, m_server_error.c_str());

  PushEvent("BRIDGE_STARTED", "{\"instance\":" + Q(m_instance) + "}");
  return WANTS_NMEA_EVENTS | WANTS_ONPAINT_VIEWPORT | WANTS_PLUGIN_MESSAGING;
}

bool james_bridge_pi::DeInit(void) {
  if (!m_alive->exchange(false)) return true;
  m_events_cv.notify_all();
  if (m_server) m_server->Stop();
  m_server.reset();
  return true;
}

int james_bridge_pi::GetAPIVersionMajor() { return 1; }
int james_bridge_pi::GetAPIVersionMinor() { return 21; }
int james_bridge_pi::GetPlugInVersionMajor() { return JAMES_BRIDGE_VERSION_MAJOR; }
int james_bridge_pi::GetPlugInVersionMinor() { return JAMES_BRIDGE_VERSION_MINOR; }
int james_bridge_pi::GetPlugInVersionPatch() { return JAMES_BRIDGE_VERSION_PATCH; }
int james_bridge_pi::GetPlugInVersionPost() { return 0; }
const char *james_bridge_pi::GetPlugInVersionPre() { return ""; }
const char *james_bridge_pi::GetPlugInVersionBuild() { return ""; }
wxBitmap *james_bridge_pi::GetPlugInBitmap() { return &m_bitmap; }
wxString james_bridge_pi::GetCommonName() { return "James Bridge"; }
wxString james_bridge_pi::GetShortDescription() { return "Local bridge between OpenCPN and the James marine interface"; }
wxString james_bridge_pi::GetLongDescription() {
  return "Lets the James marine interface (by Rumbline) read OpenCPN routes, the active route "
         "and waypoint, and route events, start and finish route drawing and move the chart, over an "
         "authenticated loopback-only connection. Route activation from James is off unless enabled "
         "in the plugin's data directory. It never steers and never sends NMEA itself.";
}

// --- callbacks from OpenCPN (GUI thread) ---------------------------------

void james_bridge_pi::SetPositionFixEx(PlugIn_Position_Fix_Ex &pfix) {
  std::lock_guard<std::mutex> lock(m_mutex);
  m_fix = pfix;
  m_fix_at = NowMs();
}

void james_bridge_pi::SetActiveLegInfo(Plugin_Active_Leg_Info &leg_info) {
  std::lock_guard<std::mutex> lock(m_mutex);
  m_leg = leg_info;
  m_leg_at = NowMs();
}

void james_bridge_pi::SetCurrentViewPort(PlugIn_ViewPort &vp) {
  std::lock_guard<std::mutex> lock(m_mutex);
  m_vp = vp;
  m_vp_at = NowMs();
}

void james_bridge_pi::SetPluginMessage(wxString &message_id, wxString &message_body) {
  std::string id = U8(message_id);
  if (id.rfind("OCPN_RTE_", 0) == 0 || id.rfind("OCPN_WPT_", 0) == 0) PushEvent(id, U8(message_body));
}

void james_bridge_pi::UpdateFollowState(int canvas_index, bool state) {
  PushEvent("JAMES_FOLLOW", "{\"canvas\":" + std::to_string(canvas_index) + ",\"follow\":" + B(state) + "}");
}

HostApi121 *james_bridge_pi::Api() { return m_host_api ? dynamic_cast<HostApi121 *>(m_host_api.get()) : nullptr; }

int james_bridge_pi::CanvasIndex() {
  wxWindow *focus = PluginGetFocusCanvas();
  for (int i = 0; focus && i < GetCanvasCount(); i++)
    if (GetCanvasByIndex(i) == focus) return i;
  return 0;
}

bool james_bridge_pi::NavigationCommandsEnabled() {
  std::ifstream f(m_data_dir + "/navigation-commands");
  std::string line;
  if (!f || !std::getline(f, line)) return false;
  while (!line.empty() && (line.back() == '\n' || line.back() == '\r' || line.back() == ' ')) line.pop_back();
  return line == "enabled";
}

void james_bridge_pi::PushEvent(const std::string &id, const std::string &body) {
  {
    std::lock_guard<std::mutex> lock(m_mutex);
    m_events.push_back({++m_seq, NowMs(), id, body.size() > 4096 ? body.substr(0, 4096) : body});
    while (m_events.size() > 200) m_events.pop_front();
  }
  m_events_cv.notify_all();
}

// --- request handling (worker threads) -------------------------------------

HttpResponse james_bridge_pi::OnGui(std::function<HttpResponse()> fn, int timeout_ms) {
  if (!*m_alive || ShuttingDown()) return Error(503, "shutting_down", "OpenCPN is shutting down.");
  auto task = std::make_shared<std::packaged_task<HttpResponse()>>(std::move(fn));
  auto fut = task->get_future();
  auto alive = m_alive;
  wxTheApp->CallAfter([task, alive] {
    if (*alive) (*task)();
  });
  if (fut.wait_for(std::chrono::milliseconds(timeout_ms)) != std::future_status::ready)
    return Error(503, "gui_busy", "OpenCPN did not respond in time (busy, or a blocking dialog is open).");
  try {
    return fut.get();
  } catch (...) {
    return Error(503, "shutting_down", "OpenCPN is shutting down.");
  }
}

HttpResponse james_bridge_pi::Handle(const HttpRequest &req) {
  auto auth = req.headers.find("authorization");
  std::string presented = auth == req.headers.end() ? "" : auth->second;
  if (presented.rfind("Bearer ", 0) != 0 || !ConstantTimeEquals(presented.substr(7), m_token))
    return Error(401, "unauthorized", "Missing or wrong bridge token.");
  // Reject browser-originated requests outright: only the James server talks to the bridge.
  if (req.headers.count("origin")) return Error(403, "forbidden", "Browser requests are not accepted.");

  const std::string &p = req.path;
  const bool get = req.method == "GET" || req.method == "HEAD";
  const bool post = req.method == "POST";

  if (get && p == "/v1/ping") return Json(200, "{\"ok\":true,\"instance\":" + Q(m_instance) + "}");
  if (get && p == "/v1/status") return OnGui([this] { return Status(); });
  if (get && p == "/v1/routes") {
    bool points = req.Param("points", "1") != "0";
    return OnGui([this, points] { return Routes(points); }, 5000);
  }
  if (get && p == "/v1/navigation") return OnGui([this] { return Navigation(); });
  if (get && p == "/v1/events") return Events(req);
  if (get && p == "/v1/files") {
    std::string kind = req.Param("kind");
    return OnGui([this, kind] { return ListFiles(kind); });
  }
  if (get && p == "/v1/file") {
    std::string kind = req.Param("kind"), name = req.Param("name");
    return OnGui([this, kind, name] { return GetFile(kind, name); });
  }
  if (get && p == "/v1/log") return LogTail(std::atoi(req.Param("lines", "200").c_str()));

  if (post && p == "/v1/canvas/focus") return OnGui([this] { return FocusCanvas(); });
  if (post && p == "/v1/canvas/zoom") {
    double f = 0;
    if (!ParseDouble(req.Param("factor"), f) || f < 0.25 || f > 4 || std::fabs(f - 1) < 1e-6)
      return Error(400, "bad_request", "factor must be between 0.25 and 4.");
    return OnGui([this, f] { return Zoom(f); });
  }
  if (post && p == "/v1/canvas/center-vessel") return OnGui([this] { return CenterVessel(); });
  if (post && p == "/v1/canvas/jump") {
    double lat, lon, ppm;
    if (!ParseDouble(req.Param("lat"), lat) || !ParseDouble(req.Param("lon"), lon) || !ParseDouble(req.Param("ppm"), ppm) ||
        std::fabs(lat) > 85 || std::fabs(lon) > 180 || ppm <= 0 || ppm > 1e4)
      return Error(400, "bad_request", "lat, lon and ppm are required and must be in range.");
    return OnGui([this, lat, lon, ppm] { return Jump(lat, lon, ppm); });
  }
  if (post && p == "/v1/windows/show") {
    std::string name = req.Param("name");
    return OnGui([this, name] { return ShowWindow(name); });
  }
  if (post && p == "/v1/routes/import") return OnGui([this, req] { return ImportRoute(req); }, 5000);
  if (post && p == "/v1/route-creation/start") return OnGui([this] { return RouteCreation(true); });
  if (post && p == "/v1/route-creation/finish") return OnGui([this] { return RouteCreation(false); }, 5000);
  if (post && (p == "/v1/navigation/activate" || p == "/v1/navigation/deactivate")) {
    std::string guid = req.Param("guid");
    if (guid.empty() || guid.size() > 64) return Error(400, "bad_request", "guid is required.");
    bool activate = p == "/v1/navigation/activate";
    return OnGui([this, guid, activate] { return SetNavigation(guid, activate); }, 5000);
  }
  if (post && p == "/v1/canvas/follow") {
    std::string e = req.Param("enable");
    if (e != "0" && e != "1") return Error(400, "bad_request", "enable must be 0 or 1.");
    return OnGui([this, e] { return SetFollow(e == "1"); });
  }

  if (!get && !post) return Error(405, "method_not_allowed", "Method not allowed.");
  return Error(404, "not_found", "Unknown endpoint.");
}

// --- endpoints ---------------------------------------------------------------

HttpResponse james_bridge_pi::Status() {
  std::ostringstream o;
  wxDialog *modal = OpenModalDialog();
  wxWindow *focus = wxWindow::FindFocus();
  wxTopLevelWindow *focus_tlw = focus ? wxDynamicCast(wxGetTopLevelParent(focus), wxTopLevelWindow) : nullptr;
  wxWindow *canvas0 = GetCanvasByIndex(0);
  wxTopLevelWindow *main = canvas0 ? wxDynamicCast(wxGetTopLevelParent(canvas0), wxTopLevelWindow) : nullptr;
  HostApi121 *api = Api();
  int canvas = CanvasIndex();
  o << "{\"bridge\":{\"name\":\"james_bridge_pi\",\"version\":" << Q(JAMES_BRIDGE_VERSION) << ",\"api\":\"1.21\"},"
    << "\"features\":{\"routeCreation\":" << B(api != nullptr) << ",\"navigation\":" << B(api != nullptr)
    << ",\"navigationCommandsEnabled\":" << B(api != nullptr && NavigationCommandsEnabled()) << ",\"follow\":true},"
    << "\"routeBeingCreated\":" << B(api && api->IsRouteBeingCreated(canvas)) << ",\"follow\":" << B(PluginGetFollowMode(canvas)) << ","
    << "\"instance\":" << Q(m_instance) << ",\"startedAt\":" << m_started_at << ",\"now\":" << NowMs() << ","
    << "\"opencpn\":{\"mainWindowTitle\":" << (main ? Q(U8(main->GetTitle())) : "null")
    << ",\"shuttingDown\":" << B(ShuttingDown()) << ",\"canvasCount\":" << GetCanvasCount()
    << ",\"appActive\":" << B(wxTheApp && wxTheApp->IsActive()) << ",\"canvasHasFocus\":" << B(CanvasHasKeyboardFocus())
    << ",\"focusWindow\":" << (focus_tlw ? Q(U8(focus_tlw->GetTitle())) : "null")
    << ",\"modalDialog\":" << (modal ? Q(U8(modal->GetTitle())) : "null") << ",\"windows\":[";
  bool first = true;
  for (const auto &entry : WindowAllowlist()) {
    wxTopLevelWindow *w = FindAllowlistedWindow(entry.first);
    if (!first) o << ",";
    first = false;
    o << "{\"name\":" << Q(entry.first) << ",\"exists\":" << B(w != nullptr) << ",\"shown\":" << B(w && w->IsShown())
      << ",\"active\":" << B(w && w->IsActive()) << "}";
  }
  o << "]}}";
  return Json(200, o.str());
}

std::string james_bridge_pi::RouteJson(const wxString &guid, bool with_points) {
  std::unique_ptr<PlugIn_Route_Ex> r = GetRouteEx_Plugin(guid);
  if (!r) return "";
  std::ostringstream o;
  int count = r->pWaypointList ? static_cast<int>(r->pWaypointList->GetCount()) : 0;
  o << "{\"guid\":" << Q(U8(r->m_GUID)) << ",\"name\":" << Q(U8(r->m_NameString)) << ",\"start\":" << Q(U8(r->m_StartString))
    << ",\"end\":" << Q(U8(r->m_EndString)) << ",\"description\":" << Q(U8(r->m_Description))
    << ",\"active\":" << B(r->m_isActive) << ",\"visible\":" << B(r->m_isVisible) << ",\"pointCount\":" << count;
  if (with_points) {
    o << ",\"points\":[";
    bool first = true;
    for (auto node = r->pWaypointList->GetFirst(); node; node = node->GetNext()) {
      PlugIn_Waypoint_Ex *wp = node->GetData();
      if (!first) o << ",";
      first = false;
      o << "{\"guid\":" << Q(U8(wp->m_GUID)) << ",\"name\":" << Q(U8(wp->m_MarkName)) << ",\"lat\":" << N(wp->m_lat)
        << ",\"lon\":" << N(wp->m_lon) << ",\"active\":" << B(wp->IsActive) << ",\"time\":";
      if (wp->m_CreateTime.IsValid())
        o << static_cast<long long>(wp->m_CreateTime.GetTicks()) * 1000;
      else
        o << "null";
      o << "}";
    }
    o << "]";
  }
  o << "}";
  FreeRouteEx(r);
  return o.str();
}

HttpResponse james_bridge_pi::Routes(bool with_points) {
  wxArrayString guids = GetRouteGUIDArray();
  std::ostringstream o;
  o << "{\"instance\":" << Q(m_instance) << ",\"activeRouteGuid\":" << Q(U8(GetActiveRouteGUID()))
    << ",\"activeWaypointGuid\":" << Q(U8(GetActiveWaypointGUID())) << ",\"routes\":[";
  bool first = true;
  for (size_t i = 0; i < guids.GetCount(); i++) {
    std::string r = RouteJson(guids[i], with_points);
    if (r.empty()) continue;
    if (!first) o << ",";
    first = false;
    o << r;
  }
  o << "],\"at\":" << NowMs() << "}";
  return Json(200, o.str());
}

std::string james_bridge_pi::FixJson() {
  if (!m_fix_at) return "null";
  std::ostringstream o;
  o << "{\"lat\":" << N(m_fix.Lat) << ",\"lon\":" << N(m_fix.Lon) << ",\"cog\":" << N(m_fix.Cog, 2) << ",\"sog\":" << N(m_fix.Sog, 2)
    << ",\"var\":" << N(m_fix.Var, 2) << ",\"hdt\":" << N(m_fix.Hdt, 2) << ",\"fixTime\":" << static_cast<long long>(m_fix.FixTime) * 1000
    << ",\"nSats\":" << m_fix.nSats << ",\"receivedAt\":" << m_fix_at << "}";
  return o.str();
}

std::string james_bridge_pi::LegJson() {
  if (!m_leg_at) return "null";
  std::ostringstream o;
  o << "{\"xte\":" << N(m_leg.Xte, 4) << ",\"btw\":" << N(m_leg.Btw, 2) << ",\"dtw\":" << N(m_leg.Dtw, 4)
    << ",\"waypointName\":" << Q(U8(m_leg.wp_name)) << ",\"arrival\":" << B(m_leg.arrival) << ",\"receivedAt\":" << m_leg_at << "}";
  return o.str();
}

std::string james_bridge_pi::ViewportJson() {
  if (!m_vp_at || !m_vp.bValid) return "null";
  std::ostringstream o;
  o << "{\"clat\":" << N(m_vp.clat) << ",\"clon\":" << N(m_vp.clon) << ",\"ppm\":" << N(m_vp.view_scale_ppm, 9)
    << ",\"rotation\":" << N(m_vp.rotation, 4) << ",\"chartScale\":" << N(m_vp.chart_scale, 0) << ",\"width\":" << m_vp.pix_width
    << ",\"height\":" << m_vp.pix_height << ",\"latMin\":" << N(m_vp.lat_min) << ",\"latMax\":" << N(m_vp.lat_max)
    << ",\"lonMin\":" << N(m_vp.lon_min) << ",\"lonMax\":" << N(m_vp.lon_max) << ",\"receivedAt\":" << m_vp_at << "}";
  return o.str();
}

HttpResponse james_bridge_pi::Navigation() {
  std::string route = U8(GetActiveRouteGUID());
  std::string wpt = U8(GetActiveWaypointGUID());
  wxArrayString guids = GetRouteGUIDArray();
  bool follow = PluginGetFollowMode(CanvasIndex());
  HostApi121 *api = Api();
  bool creating = api && api->IsRouteBeingCreated(CanvasIndex());
  std::ostringstream o;
  std::lock_guard<std::mutex> lock(m_mutex);
  o << "{\"instance\":" << Q(m_instance) << ",\"activeRouteGuid\":" << Q(route) << ",\"activeWaypointGuid\":" << Q(wpt)
    << ",\"routeCount\":" << guids.GetCount() << ",\"follow\":" << B(follow) << ",\"routeBeingCreated\":" << B(creating) << ",\"fix\":" << FixJson() << ",\"leg\":" << LegJson() << ",\"viewport\":" << ViewportJson()
    << ",\"eventSeq\":" << m_seq << ",\"now\":" << NowMs() << "}";
  return Json(200, o.str());
}

HttpResponse james_bridge_pi::Events(const HttpRequest &req) {
  long long after = std::atoll(req.Param("after", "0").c_str());
  int wait = std::atoi(req.Param("wait", "0").c_str());
  if (wait < 0) wait = 0;
  if (wait > 25) wait = 25;
  std::unique_lock<std::mutex> lock(m_mutex);
  m_events_cv.wait_for(lock, std::chrono::seconds(wait), [&] { return !*m_alive || m_seq > after; });
  std::ostringstream o;
  o << "{\"instance\":" << Q(m_instance) << ",\"latest\":" << m_seq << ",\"oldest\":" << (m_events.empty() ? 0 : m_events.front().seq)
    << ",\"events\":[";
  bool first = true;
  for (const auto &e : m_events) {
    if (e.seq <= after) continue;
    if (!first) o << ",";
    first = false;
    o << "{\"seq\":" << e.seq << ",\"at\":" << e.at << ",\"id\":" << Q(e.id) << ",\"body\":" << Q(e.body) << "}";
  }
  o << "]}";
  return Json(200, o.str());
}

HttpResponse james_bridge_pi::FocusCanvas() {
  if (wxDialog *modal = OpenModalDialog())
    return Error(409, "modal_dialog_open", "A blocking OpenCPN dialog is open: " + U8(modal->GetTitle()));
  wxWindow *canvas = GetCanvasByIndex(0);
  if (!canvas) return Error(503, "no_canvas", "No chart canvas.");
  if (wxTopLevelWindow *tlw = wxDynamicCast(wxGetTopLevelParent(canvas), wxTopLevelWindow)) {
    if (tlw->IsIconized()) tlw->Iconize(false);
    tlw->Raise();
  }
  canvas->SetFocus();
  return Json(200, "{\"requested\":true,\"canvasHasFocus\":" + B(CanvasHasKeyboardFocus()) + "}");
}

HttpResponse james_bridge_pi::Zoom(double factor) {
  PlugIn_ViewPort vp;
  {
    std::lock_guard<std::mutex> lock(m_mutex);
    vp = m_vp;
  }
  wxWindow *canvas = PluginGetFocusCanvas();
  if (!canvas || !vp.bValid || vp.view_scale_ppm <= 0) return Error(409, "no_viewport", "The chart viewport is not known yet.");
  CanvasJumpToPosition(canvas, vp.clat, vp.clon, vp.view_scale_ppm * factor);
  return Json(200, "{\"requested\":true,\"ppm\":" + N(vp.view_scale_ppm * factor, 9) + "}");
}

HttpResponse james_bridge_pi::CenterVessel() {
  PlugIn_ViewPort vp;
  PlugIn_Position_Fix_Ex fix;
  long long fix_at;
  {
    std::lock_guard<std::mutex> lock(m_mutex);
    vp = m_vp;
    fix = m_fix;
    fix_at = m_fix_at;
  }
  if (!fix_at || NowMs() - fix_at > 15000 || !std::isfinite(fix.Lat) || !std::isfinite(fix.Lon))
    return Error(409, "no_fix", "OpenCPN has no current position fix.");
  wxWindow *canvas = PluginGetFocusCanvas();
  double ppm = vp.bValid && vp.view_scale_ppm > 0 ? vp.view_scale_ppm : 0.02;
  if (canvas)
    CanvasJumpToPosition(canvas, fix.Lat, fix.Lon, ppm);
  else
    JumpToPosition(fix.Lat, fix.Lon, ppm);
  return Json(200, "{\"requested\":true,\"lat\":" + N(fix.Lat) + ",\"lon\":" + N(fix.Lon) + "}");
}

HttpResponse james_bridge_pi::Jump(double lat, double lon, double ppm) {
  wxWindow *canvas = PluginGetFocusCanvas();
  if (canvas)
    CanvasJumpToPosition(canvas, lat, lon, ppm);
  else
    JumpToPosition(lat, lon, ppm);
  return Json(200, "{\"requested\":true}");
}

HttpResponse james_bridge_pi::ShowWindow(const std::string &name) {
  bool known = false;
  for (const auto &e : WindowAllowlist()) known |= e.first == name;
  if (!known) return Error(400, "not_allowed", "Unknown window name.");
  if (wxDialog *modal = OpenModalDialog())
    return Error(409, "modal_dialog_open", "A blocking OpenCPN dialog is open: " + U8(modal->GetTitle()));
  wxTopLevelWindow *w = FindAllowlistedWindow(name);
  if (!w) return Error(404, "not_open", "That window has not been opened in this OpenCPN session yet.");
  if (w->IsIconized()) w->Iconize(false);
  w->Show(true);
  w->Raise();
  return Json(200, "{\"shown\":true,\"title\":" + Q(U8(w->GetTitle())) + "}");
}

HttpResponse james_bridge_pi::ImportRoute(const HttpRequest &req) {
  auto form = jb::ParseForm(req.body);
  auto get = [&](const std::string &k) {
    auto it = form.find(k);
    return it == form.end() ? std::string() : it->second;
  };
  std::string name = get("name");
  if (name.empty() || name.size() > 200) return Error(400, "bad_request", "A route name is required.");
  std::string guid = get("guid");
  if (guid.size() > 64) return Error(400, "bad_request", "GUID too long.");
  wxString wguid = guid.empty() ? GetNewGUID() : wxString::FromUTF8(guid.c_str());
  wxArrayString existing = GetRouteGUIDArray();
  if (existing.Index(wguid) != wxNOT_FOUND) return Error(409, "duplicate", "A route with this GUID already exists in OpenCPN.");

  auto points = form.equal_range("pt");
  std::vector<std::vector<std::string>> rows;
  for (auto it = points.first; it != points.second; ++it) {
    std::vector<std::string> fields;
    std::stringstream ss(it->second);
    std::string f;
    while (std::getline(ss, f, '|')) fields.push_back(f);
    rows.push_back(fields);
  }
  if (rows.size() < 2 || rows.size() > 2000) return Error(400, "bad_request", "A route needs 2 to 2000 points.");

  PlugIn_Route_Ex route;
  route.m_GUID = wguid;
  route.m_NameString = wxString::FromUTF8(name.c_str());
  route.m_StartString = wxString::FromUTF8(get("start").c_str());
  route.m_EndString = wxString::FromUTF8(get("end").c_str());
  route.m_Description = wxString::FromUTF8(get("description").c_str());
  route.m_isVisible = true;
  route.m_isActive = false;
  for (const auto &f : rows) {
    double lat, lon;
    if (f.size() < 2 || !ParseDouble(f[0], lat) || !ParseDouble(f[1], lon) || std::fabs(lat) > 90 || std::fabs(lon) > 180) {
      route.pWaypointList->DeleteContents(true);
      route.pWaypointList->Clear();
      return Error(400, "bad_request", "Each point needs a valid lat|lon.");
    }
    wxString wp_name = f.size() > 2 ? wxString::FromUTF8(f[2].c_str()) : wxString();
    auto *wp = new PlugIn_Waypoint_Ex(lat, lon, "circle", wp_name, GetNewGUID());
    wp->IsVisible = true;
    if (f.size() > 3 && !f[3].empty()) {
      long long t = std::atoll(f[3].c_str());
      if (t > 0) wp->m_CreateTime = wxDateTime(static_cast<time_t>(t / 1000));
    }
    route.pWaypointList->Append(wp);
  }
  bool ok = AddPlugInRouteEx(&route, true);
  route.pWaypointList->DeleteContents(true);  // OpenCPN copied the points
  route.pWaypointList->Clear();
  if (!ok) return Error(500, "insert_failed", "OpenCPN refused the route.");
  std::string read_back = RouteJson(wguid, false);
  if (read_back.empty()) return Error(500, "not_verified", "The route was submitted but OpenCPN does not list it.");
  return Json(200, "{\"imported\":true,\"route\":" + read_back + "}");
}

HttpResponse james_bridge_pi::RouteCreation(bool start) {
  HostApi121 *api = Api();
  if (!api) return Error(501, "unsupported", "Route creation through the plugin needs OpenCPN 5.14 or later.");
  if (wxDialog *modal = OpenModalDialog())
    return Error(409, "modal_dialog_open", "A blocking OpenCPN dialog is open: " + U8(modal->GetTitle()));
  int canvas = CanvasIndex();
  if (start) {
    if (api->IsRouteBeingCreated(canvas)) return Error(409, "already_creating", "A route is already being drawn in OpenCPN.");
    wxString rv = api->RouteCreatePI(canvas, true);
    if (rv != "0") return Error(503, "no_canvas", "OpenCPN did not start route creation.");
    return Json(200, "{\"started\":true,\"canvas\":" + std::to_string(canvas) + "}");
  }
  // FinishRoute keeps routes with two or more points and deletes shorter ones before it returns,
  // but returns the GUID either way: read the route back to tell which happened.
  wxString guid = api->RouteCreatePI(canvas, false);
  std::string route = guid.IsEmpty() ? std::string() : RouteJson(guid, false);
  return Json(200, "{\"finished\":true,\"guid\":" + Q(U8(guid)) + ",\"saved\":" + B(!route.empty()) +
                       ",\"route\":" + (route.empty() ? std::string("null") : route) + "}");
}

HttpResponse james_bridge_pi::SetNavigation(const std::string &guid, bool activate) {
  HostApi121 *api = Api();
  if (!api) return Error(501, "unsupported", "Route activation through the plugin needs OpenCPN 5.14 or later.");
  if (!NavigationCommandsEnabled())
    return Error(403, "navigation_commands_disabled",
                 "Route activation from James is not enabled in the OpenCPN bridge (navigation-commands file).");
  wxString wguid = wxString::FromUTF8(guid.c_str());
  if (GetRouteGUIDArray().Index(wguid) == wxNOT_FOUND) return Error(404, "not_found", "OpenCPN has no route with this GUID.");
  if (activate) {
    api->ActivateRoutePI(wguid, true);
  } else {
    // Only stop the route the caller saw as active, never a different one.
    if (GetActiveRouteGUID() != wguid) return Error(409, "not_active", "That route is not the active route.");
    api->ActivateRoutePI(wguid, false);
  }
  bool active = api->IsRouteActive(wguid);
  std::ostringstream o;
  o << "{\"requested\":true,\"active\":" << B(active) << ",\"activeRouteGuid\":" << Q(U8(GetActiveRouteGUID()))
    << ",\"activeWaypointGuid\":" << Q(U8(GetActiveWaypointGUID())) << "}";
  return Json(200, o.str());
}

HttpResponse james_bridge_pi::SetFollow(bool enable) {
  int canvas = CanvasIndex();
  PluginSetFollowMode(canvas, enable);
  return Json(200, "{\"follow\":" + B(PluginGetFollowMode(canvas)) + ",\"canvas\":" + std::to_string(canvas) + "}");
}

std::vector<std::string> james_bridge_pi::DirsFor(const std::string &kind) {
  std::vector<std::string> dirs;
  std::string priv = U8(*GetpPrivateApplicationDataLocation());
  std::string wr = priv + "/plugins/weather_routing";
  if (kind == "grib") {
    if (wxFileConfig *conf = GetOCPNConfigObject()) {
      wxString path = conf->GetPath();
      wxString dir;
      conf->SetPath("/Directories");
      if (conf->Read("GRIBDirectory", &dir) && !dir.IsEmpty()) dirs.push_back(U8(dir));
      conf->SetPath("/Settings/GRIB/FileNames");
      wxString entry;
      long idx;
      bool more = conf->GetFirstEntry(entry, idx);
      while (more) {
        wxString file;
        if (conf->Read(entry, &file)) {
          std::string d = U8(wxFileName(file).GetPath());
          if (!d.empty() && std::find(dirs.begin(), dirs.end(), d) == dirs.end()) dirs.push_back(d);
        }
        more = conf->GetNextEntry(entry, idx);
      }
      conf->SetPath(path);
    }
  } else if (kind == "wr_boats") {
    dirs.push_back(wr + "/boats");
  } else if (kind == "wr_polars") {
    dirs.push_back(wr + "/polars");
    std::string shared = U8(GetPluginDataDir("weather_routing_pi"));
    if (!shared.empty()) dirs.push_back(shared + "/data/polars");
  } else if (kind == "wr_planned") {
    dirs.push_back(wr + "/PlannedRoutes");
  } else if (kind == "wr_config") {
    dirs.push_back(wr);
  }
  return dirs;
}

static bool KindAccepts(const std::string &kind, const std::string &name) {
  std::string n = Lower(name);
  if (kind == "grib")
    return HasSuffix(n, ".grb") || HasSuffix(n, ".grb2") || HasSuffix(n, ".grib") || HasSuffix(n, ".grib2") ||
           HasSuffix(n, ".bz2") || HasSuffix(n, ".gz");
  if (kind == "wr_boats") return HasSuffix(n, ".xml");
  if (kind == "wr_polars") return HasSuffix(n, ".pol") || HasSuffix(n, ".txt") || HasSuffix(n, ".csv") || HasSuffix(n, ".xml");
  if (kind == "wr_planned") return HasSuffix(n, ".gpx");
  if (kind == "wr_config") return name == "WeatherRoutingConfiguration.xml";
  return false;
}

HttpResponse james_bridge_pi::ListFiles(const std::string &kind) {
  std::vector<std::string> dirs = DirsFor(kind);
  if (kind != "grib" && kind != "wr_boats" && kind != "wr_polars" && kind != "wr_planned" && kind != "wr_config")
    return Error(400, "bad_request", "Unknown file kind.");
  std::ostringstream o;
  o << "{\"kind\":" << Q(kind) << ",\"dirs\":[";
  for (size_t i = 0; i < dirs.size(); i++) o << (i ? "," : "") << Q(dirs[i]);
  o << "],\"files\":[";
  bool first = true;
  for (size_t i = 0; i < dirs.size(); i++) {
    DIR *d = opendir(dirs[i].c_str());
    if (!d) continue;
    int n = 0;
    while (dirent *e = readdir(d)) {
      std::string name = e->d_name;
      if (!SafeName(name) || !KindAccepts(kind, name)) continue;
      struct stat st {};
      std::string full = dirs[i] + "/" + name;
      if (stat(full.c_str(), &st) != 0 || !S_ISREG(st.st_mode)) continue;
      if (++n > 500) break;
      if (!first) o << ",";
      first = false;
      o << "{\"dir\":" << i << ",\"name\":" << Q(name) << ",\"size\":" << static_cast<long long>(st.st_size)
        << ",\"mtime\":" << static_cast<long long>(st.st_mtime) * 1000 << "}";
    }
    closedir(d);
  }
  o << "]}";
  return Json(200, o.str());
}

HttpResponse james_bridge_pi::GetFile(const std::string &kind, const std::string &name) {
  if (!SafeName(name) || !KindAccepts(kind, name)) return Error(400, "bad_request", "Invalid file name for this kind.");
  for (const auto &dir : DirsFor(kind)) {
    std::string full = dir + "/" + name;
    struct stat st {};
    if (stat(full.c_str(), &st) != 0 || !S_ISREG(st.st_mode)) continue;
    if (st.st_size > 64LL * 1024 * 1024) return Error(413, "too_large", "File is larger than 64 MB.");
    HttpResponse r;
    r.contentType = "application/octet-stream";
    r.filePath = full;
    return r;
  }
  return Error(404, "not_found", "File not found.");
}

HttpResponse james_bridge_pi::LogTail(int lines) {
  if (lines < 1) lines = 1;
  if (lines > 500) lines = 500;
  std::string dir = m_data_dir.substr(0, m_data_dir.size() - std::string("/plugins/james_bridge").size());
  std::ifstream f(dir + "/opencpn.log", std::ios::binary);
  if (!f) return Error(404, "not_found", "opencpn.log not found.");
  f.seekg(0, std::ios::end);
  std::streamoff size = f.tellg();
  std::streamoff start = size > 262144 ? size - 262144 : 0;
  f.seekg(start);
  std::string data((std::istreambuf_iterator<char>(f)), std::istreambuf_iterator<char>());
  std::vector<std::string> all;
  std::stringstream ss(data);
  std::string line;
  while (std::getline(ss, line)) all.push_back(line);
  if (start > 0 && !all.empty()) all.erase(all.begin());  // partial first line
  size_t from = all.size() > static_cast<size_t>(lines) ? all.size() - lines : 0;
  std::ostringstream o;
  o << "{\"lines\":[";
  for (size_t i = from; i < all.size(); i++) o << (i > from ? "," : "") << Q(all[i]);
  o << "]}";
  return Json(200, o.str());
}
