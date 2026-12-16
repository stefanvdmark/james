/*
 * james_bridge_pi — tiny JSON writing helpers (no external dependency).
 * Copyright (C) 2026 Rumbline. GPL-2.0-or-later, see ../LICENSE.
 */
#pragma once

#include <cmath>
#include <cstdio>
#include <string>

namespace jb {

/** JSON string literal (with quotes) for UTF-8 input. */
inline std::string Q(const std::string &s) {
  std::string o;
  o.reserve(s.size() + 2);
  o.push_back('"');
  for (unsigned char c : s) {
    switch (c) {
      case '"': o += "\\\""; break;
      case '\\': o += "\\\\"; break;
      case '\n': o += "\\n"; break;
      case '\r': o += "\\r"; break;
      case '\t': o += "\\t"; break;
      default:
        if (c < 0x20) {
          char buf[8];
          snprintf(buf, sizeof buf, "\\u%04x", c);
          o += buf;
        } else {
          o.push_back(static_cast<char>(c));
        }
    }
  }
  o.push_back('"');
  return o;
}

/** Number, or null when not finite (OpenCPN uses NaN for "no value"). */
inline std::string N(double v, int decimals = 7) {
  if (!std::isfinite(v)) return "null";
  char buf[64];
  snprintf(buf, sizeof buf, "%.*f", decimals, v);
  return buf;
}

inline std::string B(bool v) { return v ? "true" : "false"; }

}  // namespace jb
