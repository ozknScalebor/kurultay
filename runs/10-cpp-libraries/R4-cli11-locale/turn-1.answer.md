Global C++ locale'inin ondalık ayırıcı olarak virgül kullandığı durumlarda (std::locale::global) CLI11'in sayısal seçenekleri bozması düzeltildi; seçenek değerleri artık locale'den bağımsız (komut satırı ve config her zaman '.').

Kök neden (düzeltmeden önce reproduksiyon programı ve teslim edilen testler fail ederek kanıtlandı):
- Metin→sayı: `CLI::detail::lexical_cast` (float) `std::strtold` kullanıyordu; adı geçen locale'de C locale'i de virgüllü olduğundan "1.25" yanlış ayrışıyordu; Sum poli