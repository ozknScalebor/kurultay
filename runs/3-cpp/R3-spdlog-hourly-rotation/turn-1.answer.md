Fixed hourly_file_sink wall-clock rotation and added tests. One one-line test adjustment remains (see below) — the step limit hit before I could apply it.

## The bug (include/spdlog/sinks/hourly_file_sink.h)
`next_rotation_tp_()` computed the next rotation deadline from `log_clock::now()` (wall clock), ignoring the message time that triggered the rotation. With replayed timestamps (custom `log_msg.time`) the deadline stayed pinned near "now": every message in the same future hour re-rotated (wi