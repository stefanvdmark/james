/*
 * james_bridge_pi — OpenCPN plugin that lets the James marine interface read
 * OpenCPN's authoritative route and navigation state through a small,
 * authenticated, loopback-only HTTP API.
 *
 * Copyright (C) 2026 Rumbline. GPL-2.0-or-later, see ../LICENSE.
 *
 * Safety boundaries (by design, not configuration):
 *  - binds 127.0.0.1 only and requires a Bearer token;
 *  - never activates or deactivates routes, never advances waypoints,
 *    never sends NMEA or talks to an autopilot;
 *  - no generic key/mouse injection and no shell execution;
 *  - window actions are limited to showing/raising dialogs that already
 *    exist, matched against an allowlist of titles;
 *  - file reads are limited to a few known directories (GRIB, Weather
 *    Routing boats/polars/exports) and plain file names.
 */
#pragma once

#include <wx/wx.h>

#include <atomic>
#include <condition_variable>
#include <deque>
#include <memory>
#include <mutex>
#include <string>

#include "ocpn_plugin.h"
#include "http_server.h"

#define JAMES_BRIDGE_VERSION_MAJOR 0
#define JAMES_BRIDGE_VERSION_MINOR 1
#define JAMES_BRIDGE_VERSION_PATCH 0
#define JAMES_BRIDGE_VERSION "0.1.0"

struct BridgeEvent {
  long long seq;
  long long at;  // wall clock, ms since epoch
  std::string id;
  std::string body;  // raw message body (JSON text from OpenCPN), sent as a string
};

class james_bridge_pi : public opencpn_plugin_117 {
public:
  explicit james_bridge_pi(void *ppimgr);
  ~james_bridge_pi() override;

  int Init(void) override;
  bool DeInit(void) override;

  int GetAPIVersionMajor() override;
  int GetAPIVersionMinor() override;
  int GetPlugInVersionMajor() override;
  int GetPlugInVersionMinor() override;
  int GetPlugInVersionPatch() override;
  int GetPlugInVersionPost() override;
  const char *GetPlugInVersionPre() override;
  const char *GetPlugInVersionBuild() override;
  wxBitmap *GetPlugInBitmap() override;
  wxString GetCommonName() override;
  wxString GetShortDescription() override;
  wxString GetLongDescription() override;

  void SetPositionFixEx(PlugIn_Position_Fix_Ex &pfix) override;
  void SetActiveLegInfo(Plugin_Active_Leg_Info &leg_info) override;
  void SetCurrentViewPort(PlugIn_ViewPort &vp) override;
  void SetPluginMessage(wxString &message_id, wxString &message_body) override;

private:
  jb::HttpResponse Handle(const jb::HttpRequest &req);
  /** Run fn on the GUI thread and wait (bounded) for its response. */
  jb::HttpResponse OnGui(std::function<jb::HttpResponse()> fn, int timeout_ms = 3000);
  void PushEvent(const std::string &id, const std::string &body);

  // Endpoint implementations (GUI thread unless noted).
  jb::HttpResponse Status();
  jb::HttpResponse Routes(bool with_points);
  jb::HttpResponse Navigation();
  jb::HttpResponse Events(const jb::HttpRequest &req);  // worker thread
  jb::HttpResponse FocusCanvas();
  jb::HttpResponse Zoom(double factor);
  jb::HttpResponse CenterVessel();
  jb::HttpResponse Jump(double lat, double lon, double ppm);
  jb::HttpResponse ShowWindow(const std::string &name);
  jb::HttpResponse ImportRoute(const jb::HttpRequest &req);
  jb::HttpResponse ListFiles(const std::string &kind);
  jb::HttpResponse GetFile(const std::string &kind, const std::string &name);
  jb::HttpResponse LogTail(int lines);  // worker thread

  std::string RouteJson(const wxString &guid, bool with_points);
  std::string FixJson();
  std::string LegJson();
  std::string ViewportJson();
  std::vector<std::string> DirsFor(const std::string &kind);

  std::shared_ptr<std::atomic<bool>> m_alive;
  std::unique_ptr<jb::HttpServer> m_server;
  std::string m_token;
  std::string m_instance;
  std::string m_data_dir;
  std::string m_server_error;
  long long m_started_at = 0;
  int m_port = 8091;
  wxBitmap m_bitmap;

  std::mutex m_mutex;  // guards everything below
  PlugIn_Position_Fix_Ex m_fix{};
  long long m_fix_at = 0;
  Plugin_Active_Leg_Info m_leg{};
  long long m_leg_at = 0;
  PlugIn_ViewPort m_vp{};
  long long m_vp_at = 0;
  std::deque<BridgeEvent> m_events;
  long long m_seq = 0;
  std::condition_variable m_events_cv;
};
