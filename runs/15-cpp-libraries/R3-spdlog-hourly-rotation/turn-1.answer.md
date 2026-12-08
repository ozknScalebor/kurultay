Fixed hourly_file_sink to rotate based on message timestamps instead of wall clock time.

**Changes made:**

1. **`include/spdlog/sinks/hourly_file_sink.h`** - Modified `next_rotation_tp_()` to accept a `log_clock::time_point` parameter instead of using `log_clock::now()`. Updated both the constructor and `sink_it_()` to pass the appropriate time (current time at init, message time during logging). This matches the behavior of `daily_file_sink`.

2. **`tests/test_hourly_logger.cpp`** (new file)