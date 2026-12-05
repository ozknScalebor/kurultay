Button sınıfına köşe yarıçapı desteği eklendi (T1):

**Değişiklikler**
- `include/nanogui/button.h`: `int mCornerRadius` alanı (korumalı) ile `cornerRadius()` ve `setCornerRadius(int)` metotları eklendi. `-1` (varsayılan) "tema değerini kullan" anlamına gelir: `cornerRadius()` tema atanmışsa `Theme::mButtonCornerRadius`'ı döndürür — `Widget::fontSize()`'taki mevcut kalıbın aynısı. `0` geçerli bir değerdir (keskin köşe), "ayarlanmamış" sayılmaz.
- `src/button.cpp`: kurucuda `mCornerRadius(-1)` il