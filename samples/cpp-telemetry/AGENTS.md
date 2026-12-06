# Telemetry – project rules (for agents)

- **C++17**, standard library only; no external dependencies. Compiler: GCC ≥ 9, Clang ≥ 10 or MSVC 2019+.
- Headers in `include/telemetry/`, sources in `src/`; CMake picks up every new `.cpp` by itself (GLOB CONFIGURE_DEPENDS).
- The Debug build uses AddressSanitizer + UBSan: out-of-bounds reads/writes and undefined behaviour fail the tests.
- No raw `new`/`delete`; ownership with `std::vector`, `std::unique_ptr`. Buffer accesses always check the length first.
- Tests live in `tests/` and use `mini_test.hpp` (`TEST(name) { CHECK(...); CHECK_EQ(a, b); CHECK_NEAR(a, b, eps); CHECK_THROWS(expr, type); }`);
  every `tests/*.cpp` file goes into one test program.
- Build: `cmake -S . -B build -DCMAKE_BUILD_TYPE=Debug && cmake --build build --config Debug -j4`
- Test: `ctest --test-dir build -C Debug --output-on-failure` (without CMake: `make test`)
- Error messages in English; public API changes are documented in the header with a `///` comment.
