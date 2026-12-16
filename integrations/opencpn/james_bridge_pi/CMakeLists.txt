# james_bridge_pi — OpenCPN plugin for the James marine interface.
# Builds a plain (unmanaged) Linux plugin library against the system wxWidgets 3.2
# (the toolkit OpenCPN 5.14 uses). Needs OpenCPN 5.14 or later (plugin API 1.21).
# For the Flatpak OpenCPN, use ./install.sh --flatpak (builds inside the Flatpak SDK).
#
#   cmake -S . -B build -DCMAKE_BUILD_TYPE=Release && cmake --build build
#
# Install: copy build/libjames_bridge_pi.so to ~/.local/lib/opencpn/ (see install.sh).
cmake_minimum_required(VERSION 3.16)
project(james_bridge_pi VERSION 0.2.0 LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_POSITION_INDEPENDENT_CODE ON)
if(NOT CMAKE_BUILD_TYPE)
  set(CMAKE_BUILD_TYPE Release)
endif()

find_package(wxWidgets 3.2 REQUIRED COMPONENTS aui core base)
include(${wxWidgets_USE_FILE})
find_package(Threads REQUIRED)

add_library(james_bridge_pi SHARED
  src/james_bridge_pi.cpp
  src/http_server.cpp
)
target_include_directories(james_bridge_pi PRIVATE src third_party/opencpn)
target_compile_options(james_bridge_pi PRIVATE -Wall -Wextra -Wno-unused-parameter -Wno-overloaded-virtual -fvisibility=hidden)
# The OpenCPN plugin API symbols are provided by the opencpn executable at load time.
target_link_libraries(james_bridge_pi PRIVATE ${wxWidgets_LIBRARIES} Threads::Threads)
# DECL_EXP in ocpn_plugin.h marks the exported entry points (create_pi / destroy_pi).
target_compile_definitions(james_bridge_pi PRIVATE MAKING_PLUGIN)
