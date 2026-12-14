Button sınıfına köşe yarıçapı eklemek için önce `include/nanogui/button.h` ve `src/button.cpp` dosyalarını okuyorum.

Şimdi tema tarafındaki `mButtonCornerRadius` tanımına ve Python bağlamalarına bakıyorum (projedeki mevcut desenleri doğru takip etmek için).

Şimdi değişiklikleri yapıyorum. Önce `include/nanogui/button.h`:

Şimdi `src/button.cpp`: kurucuda başlangıç değeri ve çizimde kullanım:

Değişiklikleri doğrulamak için `draw` fonksiyonunun güncel halini okuyorum ve `button.cpp` içinde eski kullanım kalmadığını kontrol ediyorum:

Tamamlandı. Yaptığım değişiklikler:

**`include/nanogui/button.h`**
- `cornerRadius()` getter ve `setCornerRadius(float)` setter eklendi (`textColor`/`setTextColor`'ın altında).
- `float mCornerRadius` üye değişkeni eklendi.

**`src/button.cpp`**
- Kurucuda `mCornerRadius(-1.0f)` ile başlatılıyor.
- `draw()` içinde üç `nvgRoundedRect` çağrısı (dolgu yolu + iki kenarlık çizgisi) artık sabit `mTheme->mButtonCornerRadius` yerine hesaplanan `cornerRadius` değerini kullanıyor:

```cpp
float cornerRadius = mCornerRadius == -1.0f ? (float) mTheme->mButtonCornerRadius
                                            : mCornerRadius;
```

Tasarım notları:
- `-1.0f` değeri "temadaki değeri kullan" anlamında sentinel olarak seçildi; bu, projedeki `mFontSize == -1` konvansiyonuyla aynı desendir. Böylece varsayılan davranış korunuyor (tema değeri 2) ve mevcut tüm butonlar eskisi gibi çiziliyor — sadece `setCornerRadius(örn. 8.f)` çağıran buton değişir.
- Dolgu yolu eski davranışla aynı şekilde 1 piksel içeri çekiliyor (`cornerRadius - 1`).

Doğrulama ve sınırlamalar:
- Derleme/çalıştırma testi **yapılamadı**: `ext/nanovg`, `ext/glfw`, `ext/eigen`, `ext/pybind11` alt modülleri bu klasörde bulunmadığı için CMake derlemesi bu haliyle çalışmaz. Değişikliği elle gözden geçirdim; küçük ve projedeki mevcut örüntüleri izleyen bir değişiklik, ancak derleme doğrulaması eksik.
- İstenmediği için Python bağlamalarına (`python/button.cpp`) ve `save`/`load` serileştirmesine dokunmadım; serileştirme yapılmayan bir butonun köşe yarıçapı kaydet/yükle sonrası tema varsayılanına döner. İsterseniz ikisini de ekleyebilirim.