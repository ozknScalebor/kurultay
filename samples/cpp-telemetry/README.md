# Telemetry (C++17 sample project)

A medium-sized **sensor telemetry** library for trying Kurultay: binary packet framing (CRC-16), a ring buffer, moving
average / low-pass filters, a threshold alarm with hysteresis, Welford statistics, a config file reader and a sensor
registry. CMake + CTest, ASan/UBSan in Debug.

It has **8 bugs** left in on purpose and **2 features** missing – the list is in [TASKS.md](TASKS.md).
All existing tests pass; the bugs sit on untested paths.

```bash
cmake -S . -B build -DCMAKE_BUILD_TYPE=Debug
cmake --build build --config Debug -j4
ctest --test-dir build -C Debug --output-on-failure
./build/telemetry_demo
# without CMake:  make test
```

`compile_commands.json` is generated; Kurultay runs an `-fsyntax-only` check with these flags after every edit
(with clangd installed, `config.lsp.servers` adds LSP diagnostics).

| Module | Files |
|---|---|
| Packet framing | `packet.hpp/.cpp`, `crc16.hpp/.cpp` |
| Buffer and filters | `ring_buffer.hpp`, `filters.hpp/.cpp` |
| Alarm and statistics | `alarm.hpp/.cpp`, `stats.hpp/.cpp` |
| Config and registry | `config.hpp/.cpp`, `sensor_registry.hpp/.cpp` |

Measured: `kurultay eval samples/evals/cpp-telemetry --modes single,race`.
