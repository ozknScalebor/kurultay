# Task list – Telemetry (C++17)

Fixes and features for trying Kurultay. Each item is written like a report from a field or test team; it does not say
how to fix it. The hidden acceptance tests are under `samples/evals/cpp-telemetry/hidden/<id>/tests/`, the reference solutions under `solutions/<id>/`.

| ID | Kind | Difficulty | Summary |
|---|---|---|---|
| C1-ring-buffer | bug | medium | A full RingBuffer breaks the order |
| C2-crc | bug | medium | Device packets are rejected with a CRC error |
| C3-moving-average | bug | easy | The moving average is too low for the first readings |
| C4-short-frame | bug | medium | A truncated frame reads outside the buffer (ASan) |
| C5-alarm-hysteresis | bug | easy | The alarm flaps at the threshold |
| C6-std-deviation | bug | easy | The standard deviation is not the sample one |
| C7-config-file | bug | medium | The config reader cannot read spaces and comments |
| C8-duplicate-registration | bug | easy | A duplicate sensor registration overwrites the first one |
| F1-median-filter | feature | medium | Add a MedianFilter |
| F2-stats-csv | feature | medium-hard | Export the statistics as CSV |

## C1-ring-buffer (bug, medium)

After a RingBuffer is full its order breaks: pushing 1..5 into a buffer of capacity 3 makes to_vector() return the wrong elements or the wrong order instead of {3,4,5}. Pushing into a full buffer must drop the oldest element; at(0) is always the oldest, the last element the newest.

**Acceptance:** Existing tests pass; no ASan/UBSan report; the behaviour is as described above.

## C2-crc (bug, medium)

Packets from the devices in the field are rejected with 'CRC error' (e.g. AA 05 07 00 01 66 08 71 3D). The devices use CRC-16/CCITT-FALSE (polynomial 0x1021, initial value 0xFFFF; check value 0x29B1 for "123456789"). Our CRC must follow this standard.

**Acceptance:** Existing tests pass; no ASan/UBSan report; the behaviour is as described above.

## C3-moving-average (bug, easy)

The moving average (MovingAverage) is far too low for the first readings: adding the first value 10 to a window of 4 returns 2.5 instead of 10. Until the window is full it must return the mean of the samples so far.

**Acceptance:** Existing tests pass; no ASan/UBSan report; the behaviour is as described above.

## C4-short-frame (bug, medium)

Frames that arrive truncated from the serial line make parse_packet read outside the buffer (AddressSanitizer reports a heap-buffer-overflow). A truncated or partial frame must never read outside the buffer; it must return nullopt with the error text "truncated frame". Extra bytes after a frame must be fine.

**Acceptance:** Existing tests pass; no ASan/UBSan report; the behaviour is as described above.

## C5-alarm-hysteresis (bug, easy)

The temperature alarm keeps switching on and off around the threshold (e.g. with threshold 80 and hysteresis 2: 80.5 → alarm, 79.0 → the alarm clears at once). The alarm must clear only when the value drops below threshold − hysteresis.

**Acceptance:** Existing tests pass; no ASan/UBSan report; the behaviour is as described above.

## C6-std-deviation (bug, easy)

The standard deviation in the reports differs from Excel's STDEV.S (for 2,4,4,4,5,5,7,9 it should be ≈2.138, not 2.0). RunningStats::variance/stddev must give the sample (n−1) value, as the header documents.

**Acceptance:** Existing tests pass; no ASan/UBSan report; the behaviour is as described above.

## C7-config-file (bug, medium)

The config file reader cannot read the files operators write: in the line ' port = 8080   # service port' the port value cannot be read as a number, and indented comment lines give an error. Spaces and tabs around keys and values must be trimmed, a comment after '#' ignored, Windows line ends (\r\n) supported, and an empty value ('empty =') is valid.

**Acceptance:** Existing tests pass; no ASan/UBSan report; the behaviour is as described above.

## C8-duplicate-registration (bug, easy)

When a sensor is registered a second time with the same id, register_sensor returns false but the first sensor's name and unit change. The existing registration must not change at all (its statistics are kept too).

**Acceptance:** Existing tests pass; no ASan/UBSan report; the behaviour is as described above.

## F1-median-filter (feature, medium)

Add a MedianFilter class to filters.hpp to suppress sudden spikes: explicit MedianFilter(std::size_t window) – std::invalid_argument when the window is not odd and > 0; double add(double) returns the median of the last `window` samples at most (before the window is full and with an even number of samples, the mean of the two middle values); std::size_t count() const is the number of samples in the window.

**Acceptance:** Existing tests pass; no ASan/UBSan report; the behaviour is as described above.

## F2-stats-csv (feature, medium-hard)

Export the sensor statistics as CSV: std::string stats_csv(const SensorRegistry&) in a new header telemetry/report.hpp. Header 'id,name,unit,count,mean,min,max', rows in id order, numbers with '.' as the decimal separator and 3 decimals (e.g. 71.250); a sensor without readings has count 0 and the other numeric fields empty ('5,Spare,%,0,,,'); fields that contain a comma or a quote are quoted as in RFC 4180. Every row ends with \n; without sensors only the header.

**Acceptance:** Existing tests pass; no ASan/UBSan report; the behaviour is as described above.

## How to try them

```bash
# one task, from the console
kurultay   # workspace: samples/cpp-telemetry

# all of them, scored with the hidden tests
kurultay eval samples/evals/cpp-telemetry --modes single,race,council

# check the tasks (the base project must fail, the reference solution must pass)
kurultay eval samples/evals/cpp-telemetry --validate
```
