Button sınıfını inceleyip köşe yarıçapı metotlarını ekleyeceğim. Önce ilgili dosyaları okuyayım.

Theme dosyasındaki `mButtonCornerRadius` tanımını ve sınıfta benzer bir "tema değeri / özel değer" kalıbı olup olmadığını kontrol edeyim.

Şimdi `Widget` sınıfında `fontSize` gibi alanların serileştirmede nasıl ele alındığına bakayım (kapsam kararı için).

Desen net: `mFontSize == -1` → tema değeri kalıbı bu sınıfta zaten var. Python bağlamalarını da kontrol edeyim.

Yapı net. Sınıftaki `mFontSize == -1 → tema değeri` kalıbını aynen köşe yarıçapına uygulayacağım; böylece varsayılan davranış (temadan gelme) korunur, istenirse özel değer verilebilir. Diğer tüm Button alanları `save`/`load`'a dahil olduğundan yeni alanı da ekliyorum.

Şimdi `button.cpp`'de kurucu, çizim ve serileştirmeyi güncelliyorum.

Değişiklikleri doğrulamak için dosyaların ilgili bölümlerini kontrol edeyim.

Tamamlandı. `Button` sınıfına köşe yarıçapı alanı eklendi ve çizimde kullanıldı:

**`include/nanogui/button.h`**
- `cornerRadius()` getter ve `setCornerRadius(int)` setter eklendi (satır 76–79)
- `int mCornerRadius` üyesi eklendi (satır 171)

**`src/button.cpp`**
- Kurucuda `mCornerRadius(-1)` ile başlatılıyor (satır 23)
- `draw()` içinde: `int cr = mCornerRadius == -1 ? mTheme->mButtonCornerRadius : mCornerRadius;` (satır 120) ve üç `nvgRoundedRect` çağrısının (dolgu + iki kenarlık) hepsi `cr` kullanıyor
- `save()`/`load()`'a `"cornerRadius"` eklendi (satır 232, 244)

Tasarım notları:
- Sınıftaki `mFontSize` kalıbı izlendi: varsayılan `-1` → tema değeri (`mTheme->mButtonCornerRadius`, varsayılan 2) kullanılır, böylece mevcut davranış değişmedi. `button->setCornerRadius(8)` gibi bir çağrıyla buton bazında geçersiz kılınabilir.
- Sınıftaki diğer tüm alanlar serileştirildiğinden yeni alan da `save`/`load`'a dahil edildi; `load` diğer anahtarlar gibi bu anahtarı da zorunlu tutar (eski kayıtlar bu anahtarı içermezse yüklenmez — projedeki mevcut desen).
- Python bağlamaları (`python/button.cpp`) istenmediği için dokunulmadı; isterseniz `cornerRadius`/`setCornerRadius` bağlamalarını da ekleyebilirim.

Doğrulama: `ext/nanovg`, `ext/glfw`, `ext/eigen`, `ext/pybind11` alt modülleri bu klasörde bulunmadığından derleme çalıştırılamadı; bu yüzden değişikliği derleyerek doğrulayamadım. Yapılan düzenlemeleri okuyarak kontrol ettim, sözdizimsel olarak uyumlu (üye başlatma sırası bildirim sırasıyla aynı, `cr` üç çizim noktasında da tanımlı kapsam içinde).