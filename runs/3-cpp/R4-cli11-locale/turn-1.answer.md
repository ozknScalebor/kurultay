## Rapor (T1 – Global locale'den bağımsız sayısal seçenek değerleri)

### Bulunan kök neden

CLI11 sayıları iki yönde locale'e duyarlı API'lerle çeviriyordu:

**Metin → sayı (parse):**
- `include/CLI/TypeTools.hpp` ~1170: floating `lexical_cast` `std::strtold` kullanıyordu. `std::locale::global(std::locale("de_DE.UTF-8"))` gibi **isimli** bir locale C locale'ini de değiştirdiği (`setlocale`) için strtold artık `1,25`'i kabul eder, `1.25`'i reddeder; reddedilen `.` sonra `get_group_separators()`