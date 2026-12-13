Şimdi düzenlemeleri yapıyorum:

Derleme doğrulaması için durum kontrolü:

`Button` sınıfına köşe yarıçapı desteği eklendi:

- **include/nanogui/button.h**: `cornerRadius()` getter ve `setCornerRadius(float)` setter eklendi; `mCornerRadius` üyesi tanımlandı (varsayılan `-1.0f` = tema değeri kullan).
- **src/button.cpp**: Yapılandırıcıda `mCornerRadius(-1.0f)` başlatıldı; `draw()` içindeki üç `nvgRoundedRect` çağrısı artık `cr` kullanıyor (`mCornerRadius >= 0` ise onu, değilse `mTheme->mButtonCornerRadius`). Ayrıca `save()`/`load()` fonksiyonlarına eklendi — eski kayıtlarda anahtar yoksa tema varsayılanına geri düşüyor.

Kullanım: `button->setCornerRadius(10.f);` — `-1` (varsayılan) temas değerine döner.

**Doğrulayamadıklarım:** `ext/nanovg`, `ext/glfw`, `ext/eigen`, `ext/pybind11` alt modülleri bu klasörde olmadığı için (Eigen başlıkları dahil edilemediği için) derleme yapıp kodun derlendiğini ve çizim çıktısını görsel olarak doğrulayamadım. Değişiklikler yalnızca mevcut deseni izleyen basit eklemelerdir.