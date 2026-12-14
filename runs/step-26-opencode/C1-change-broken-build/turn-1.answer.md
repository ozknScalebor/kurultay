`mButtonCornerRadius` bir `int`. Kod tabanındaki `-1` varsayılanı → tema değeri deseni (örn. `mFontSize`) ile uyumlu şekilde ekliyorum.

Şimdi `button.cpp` içinde kurucu ve çizim:

Değişiklikleri doğrulamak için ilgili bölümleri okuyayım:

Tamamdır. Yapılan değişiklikler:

- **include/nanogui/button.h**: `cornerRadius()` (button.h:82) ve `setCornerRadius(int)` (button.h:85) metotları ile `mCornerRadius` üyesi eklendi. `-1` değeri "temadaki `mButtonCornerRadius` değerini kullan" anlamında; bu, koddaki `mFontSize == -1 ? mTheme->...` desenine uygun.
- **src/button.cpp**: Kurucuda `mCornerRadius(-1)` başlatması (button.cpp:23) ve `draw()` içinde `cr` hesaplanıp üç `nvgRoundedRect` çağrısının hepsinde tema değeri yerine kullanıldı (button.cpp:122-154), böylece arka plan, dış ve iç kenarlıklar hep aynı yarıçapı paylaşıyor.

Notlar:
- `ext/eigen` (ve diğer submodule'ler: nanovg, glfw, pybind11) klasörde olmadığı için derleme yapılıp doğrulanamadı; değişiklik yalnızca kaynak üzerinden incelenebildi.
- `python/button.cpp` bağlamalarına bu metotları eklemedim (yalnızca istenen alanla sınırlı kaldım); isterseniz ekleyebilirim.