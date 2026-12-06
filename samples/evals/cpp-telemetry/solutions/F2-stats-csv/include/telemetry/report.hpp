#pragma once
#include <string>

#include "telemetry/sensor_registry.hpp"

namespace telemetry {

/// Sensor statistics as CSV: "id,name,unit,count,mean,min,max", in id order, 3 decimals,
/// numeric fields empty for a sensor without readings. Fields with commas/quotes are quoted per RFC 4180.
std::string stats_csv(const SensorRegistry& registry);

}  // namespace telemetry
