#include "mini_test.hpp"
#include <string>
#include "telemetry/report.hpp"
#include "telemetry/sensor_registry.hpp"

using namespace telemetry;

TEST(hidden_stats_csv) {
    SensorRegistry r;
    r.register_sensor(2, "Pump, main line", "bar");
    r.register_sensor(1, "Boiler \"A\"", "°C");
    r.register_sensor(5, "Spare", "%");
    r.record(1, 70.0);
    r.record(1, 72.5);
    r.record(2, 3.25);
    const std::string expected =
        "id,name,unit,count,mean,min,max\n"
        "1,\"Boiler \"\"A\"\"\",°C,2,71.250,70.000,72.500\n"
        "2,\"Pump, main line\",bar,1,3.250,3.250,3.250\n"
        "5,Spare,%,0,,,\n";
    CHECK_EQ(stats_csv(r), expected);
    CHECK_EQ(stats_csv(SensorRegistry{}), std::string("id,name,unit,count,mean,min,max\n"));
}
