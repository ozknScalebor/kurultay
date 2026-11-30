# java-maven

A small Maven project (JUnit 4, Java 11) with no Kurultay configuration. The on-demand test
"Build commands found by themselves" (`.github/workflows/build-detect.yml`) checks that Kurultay
finds its build from `pom.xml`, and – with a CI pipeline that passes the platform profile from
outside (`-P%PLATFORM%`) – takes the profile of `pom.xml` that is activated for the operating system.
