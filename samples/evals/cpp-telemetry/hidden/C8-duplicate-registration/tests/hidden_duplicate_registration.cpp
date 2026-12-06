#include "mini_test.hpp"
#include <string>
#include "telemetry/sensor_registry.hpp"

using namespace telemetry;

TEST(hidden_duplicate_registration_changes_nothing) {
    SensorRegistry r;
    CHECK(r.register_sensor(1, "Boiler", "°C"));
    r.record(1, 70.0);
    CHECK(!r.register_sensor(1, "Pump", "bar"));
    CHECK_EQ(r.find(1)->name, std::string("Boiler"));
    CHECK_EQ(r.find(1)->unit, std::string("°C"));
    CHECK_EQ(r.stats(1).count(), 1u);
    CHECK_EQ(r.sensors().size(), 1u);
}
