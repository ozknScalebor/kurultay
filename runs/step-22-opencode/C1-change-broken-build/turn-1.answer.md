Şimdi düzenlemeleri yapıyorum:

Tamamlandı:

- **include/nanogui/button.h**: `cornerRadius()` ve `setCornerRadius(float)` metotları (button.h:93-97) ile `mCornerRadius` üye değişkeni eklendi.
- **src/button.cpp**: Kurucuda `mCornerRadius`, temadaki `mTheme->mButtonCornerRadius` değerinden başlatılıyor (button.cpp:24); `draw()` içindeki üç `nvgRoundedRect` çağrısı artık tema değeri yerine `mCornerRadius` kullanıyor (button.cpp:125, 148, 154).

Not: `ext/nanovg`, `ext/glfw`, `ext/eigen` ve `ext/pybind11` alt modülleri bu klasörde bulunmadığı için derleme yapıp değişikliği derleyiciyle doğrulayamadım; sadece kaynak üzerinden kontrol ettim. Ayrıca `mCornerRadius` değerini kasıtlı olarak `save`/`load` serileştirmesine eklemedim (eski kayıtlı dosyalarda anahtar eksik olduğu için `load` başarısız olurdu); isterseniz ekleyebilirim.