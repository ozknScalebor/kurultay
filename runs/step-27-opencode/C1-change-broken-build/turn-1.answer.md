Tema değeri `mTheme->mButtonCornerRadius` (int, varsayılan 2). Deseni takip ederek ekliyorum — `-1` değeri "temayı kullan" anlamına gelecek.

Şimdi `button.cpp`: yapıcı başlatması ve çizimde kullanım.

Değişiklikler tamamlandı. Özet:

- **include/nanogui/button.h**: `cornerRadius()` / `setCornerRadius(float)` metotları ve `mCornerRadius` üyesi eklendi.
- **src/button.cpp**: Yapıcıda `mCornerRadius(-1.0f)` ile başlatılıyor; `draw()` içinde negatifse `mTheme->mButtonCornerRadius` kullanılıyor, aksi halde atanmış değer üç `nvgRoundedRect` çağrısının hepsinde (`cr`, iç dolgu için `cr - 1`) kullanılıyor.

Not: ext alt modülleri (eigen, glfw, pybind11, nanovg) bu klasörde olmadığı için derleme/yapı doğrulaması yapılamadı; değişiklik yalnızca kod incelemesiyle doğrulandı. Serileştirme (`save`/`load`) istenmediği için dokunulmadı.