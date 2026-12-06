cmake_minimum_required(VERSION 3.16)
project(telemetry LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)
set(CMAKE_EXPORT_COMPILE_COMMANDS ON) # compile_commands.json for Kurultay / clangd

if(NOT CMAKE_BUILD_TYPE AND NOT CMAKE_CONFIGURATION_TYPES)
  set(CMAKE_BUILD_TYPE Debug)
endif()

option(TELEMETRY_SANITIZE "AddressSanitizer + UBSan in Debug builds" ON)

file(GLOB TELEMETRY_SOURCES CONFIGURE_DEPENDS ${CMAKE_CURRENT_SOURCE_DIR}/src/*.cpp)
list(REMOVE_ITEM TELEMETRY_SOURCES ${CMAKE_CURRENT_SOURCE_DIR}/src/main.cpp)
add_library(telemetry STATIC ${TELEMETRY_SOURCES})
target_include_directories(telemetry PUBLIC ${CMAKE_CURRENT_SOURCE_DIR}/include)

if(MSVC)
  target_compile_options(telemetry PUBLIC /W4 /utf-8)
else()
  target_compile_options(telemetry PUBLIC -Wall -Wextra -Wpedantic)
  if(TELEMETRY_SANITIZE AND CMAKE_BUILD_TYPE STREQUAL "Debug" AND NOT WIN32)
    target_compile_options(telemetry PUBLIC -fsanitize=address,undefined -fno-omit-frame-pointer)
    target_link_options(telemetry PUBLIC -fsanitize=address,undefined)
  endif()
endif()

add_executable(telemetry_demo src/main.cpp)
target_link_libraries(telemetry_demo PRIVATE telemetry)

enable_testing()
file(GLOB TELEMETRY_TESTS CONFIGURE_DEPENDS ${CMAKE_CURRENT_SOURCE_DIR}/tests/*.cpp)
add_executable(telemetry_tests ${TELEMETRY_TESTS})
target_link_libraries(telemetry_tests PRIVATE telemetry)
target_include_directories(telemetry_tests PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/tests)
add_test(NAME telemetry_tests COMMAND telemetry_tests)
set_tests_properties(telemetry_tests PROPERTIES TIMEOUT 120) # a hang must fail, not block the run
