Şimdi düzenlemeleri yapıyorum:

Şimdi `button.cpp` içinde kurucu ve çizim kodu:

Değişiklikleri doğrulamak için dosyaların son halini kontrol ediyorum:

`Button` sınıfına köşe yarıçapı desteği eklendi:

- **include/nanogui/button.h**: `cornerRadius()` ve `setCornerRadius(float)` metotları ile `mCornerRadius` üyesi eklendi (include/nanogui/button.h:75-79). Mevcut `mFontSize` deseniyle uyumlu olarak `-1` değeri "tema varsayılanını kullan" anlamına gelir.
- **src/button.cpp**: Kurucuda `mCornerRadius(-1.0f)` ile başlatıldı (src/button.cpp:22). `draw()` içinde üç `nvgRoundedRect` çağrısı artık `mTheme->mButtonCornerRadius` yerine bu değeri kullanıyor (src/button.cpp:120-154).

Not: `ext/nanovg`, `ext/glfw`, `ext/eigen`, `ext/pybind11` alt modülleri bu klasörde olmadığı için derleme yapamadım; değişiklikler derlenerek doğrulanamadı. Ayrıca `save`/`load` serileştirmesine `cornerRadius` eklenmedi (istenmedi); isterseniz oraya da ekleyebilirim.