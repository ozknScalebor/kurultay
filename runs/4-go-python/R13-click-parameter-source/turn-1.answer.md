Made `ctx.get_parameter_source(name)` available while a value is being converted and while parameter callbacks run (including eager ones).

Changes in src/click/core.py:
- `Parameter.handle_parse_result` now calls `ctx.set_parameter_source(self.name, source)` right after `consume_value`, i.e. before `process_value` (which runs `type_cast_value` → `ParamType.convert` and the parameter callback). Previously the source was only recorded after processing, so lookups returned `None` inside convert/ca