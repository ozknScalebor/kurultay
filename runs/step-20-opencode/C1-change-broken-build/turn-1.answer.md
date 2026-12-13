`mButtonCornerRadius` is an `int` in the theme, so I'll follow the existing `fontSize == -1` pattern (theme default). Now making the edits:

Now `button.cpp` — constructor initialization and the drawing code:

Şimdi Python bağlamalarına ekliyorum:

Son hali kontrol ediyorum:

Değişiklikler tamamlandı. Özet (Türkçe):

- **include/nanogui/button.h**: `cornerRadius()` / `setCornerRadius(int)` metotları (87–97 satır civarı) ve `int mCornerRadius` üyesi eklendi. `fontSize` ile aynı kalıp izlendi: `-1` değeri tema varsayılanını (`Theme::mButtonCornerRadius`) kullanır.
- **src/button.cpp**: Kurucuda `mCornerRadius(-1)` başlatılıyor (button.cpp:23); `draw()` içinde `cr` hesaplanıp (button.cpp:120) üç `nvgRoundedRect` çağrısında tema değeri yerine kullanılıyor (button.cpp:125,147,153). Böylece mevcut davranış korunuyor, sadece `setCornerRadius` çağrılınca değişiyor.
- **python/button.cpp**: Python bağlamalarına `cornerRadius` / `setCornerRadius` kaydı eklendi (D makrosu başlıktaki `///` açıklamalarından üretilir).

**Doğrulayamadıklarım**: `ext/nanovg`, `ext/glfw`, `ext/eigen`, `ext/pybind11` alt modülleri bu klasörde olmadığı için derleme/test çalıştırılamadı. Şunlar kontrol edilemedi: 1) C++ derlemesi (nanovg.h bağımlılığı), 2) pybind11'in `D(Button, cornerRadius)` DOC dizelerini başlıktan üretip üretmediği (mkdoc çıktısı pybind11 deposuna bağlı), 3) çizim çıktısının görsel doğrulaması. Kullanım örneği: `button->setCornerRadius(10);` — geri almak için `setCornerRadius(-1)`.