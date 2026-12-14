Tema değeri `int` olduğu için, `mFontSize` desenini izliyorum: varsayılan `-1` tema değerini kullanır. Şimdi ekliyorum.

Şimdi `button.cpp`: kurucu başlangıcı ve çizimde kullanım.

Tamamlandı. Yapılan değişiklikler:

**include/nanogui/button.h**
- `cornerRadius()` ve `setCornerRadius(int)` metotları eklendi (button.h:93-97)
- `mCornerRadius` üyesi eklendi; varsayılan `-1`, yani tema değeri (`Theme::mButtonCornerRadius`) kullanılır — `mFontSize` alanındaki mevcut desenle aynı mantık

**src/button.cpp**
- Kurucuda `mCornerRadius(-1)` başlangıç değeri
- `draw()` içinde üç `nvgRoundedRect` çağrısı artık `mTheme->mButtonCornerRadius` yerine yerel `cr` değişkenini kullanıyor (button.cpp:120), dolayısıyla `setCornerRadius` ile verilen değer çizimde geçerli oluyor

Not: ext/glfw, ext/eigen, ext/pybind11 alt modülleri eksik olduğu için derleme/derleme doğrulaması yapılamadı; yalnızca kaynak düzeyinde gözden geçirdim. Ayrıca yeni alan bilinçli olarak `save`/`load` serileştirmesine eklenmedi — eklenirse eski kayıtlı durum dosyaları `load`'da başarısız olurdu; isterseniz ekleyebilirim.