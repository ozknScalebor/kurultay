Fixed hourly_file_sink to rotate on message timestamps instead of the wall clock, and added tests.

Root cause & fix (include/spdlog/sinks/hourly_file_sink.h, mirroring daily_file_sink):
- `next_rotation_tp_()` read `log_clock::now()` internally, so even after opening the file matching `msg.time`, the next rotation deadline was recomputed from the wall clock — messages with custom/replayed `log_msg.time` all landed in the current wall-hour file (with `truncate=true` the first one was even wiped