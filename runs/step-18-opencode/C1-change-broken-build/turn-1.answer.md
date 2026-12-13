Şimdi değişiklikleri yapıyorum. Önce `button.h`:

Şimdi `src/button.cpp` — kurucu, çizim ve seri kaydetme/yükleme:

Python bağlamalarını da ekleyorum:

Python `D(...)` doc makrolarının `py_doc.h` içinde tanımlı olması gerekip gerekmediğini kontrol edeyim:

`D(Button, cornerRadius)` makrosu `py_doc.h` içindeki `__doc_nanogui_Button_cornerRadius` değişkenine genişliyor; o yüzden iki doc girdisi eklemem gerek:

Derleme doğrulaması yapamam çünkü `ext/eigen`, `ext/glfw`, `ext/nanovg`, `ext/pybind11` alt modülleri bu klasörde yok — derleme bağımlılıkları burada bulunmuyor, bu yüzden bu eksiklik yüzünden kodun derlenip derlenmediğini kontrol edemedim. Sadece son halini gözden geçiriyorum:

Tamamlandı. Yaptığım değişiklikler:

- `include\nanogui\button.h`: `cornerRadius()` ve `setCornerRadius(int)` metotları ile `mCornerRadius` üye değişkeni eklendi (include\nanogui\button.h:82-85, 168-174).
- `src\button.cpp`: Kurucuda `mCornerRadius(-1)` başlatılıyor (src\button.cpp:24); `draw()` içindeki üç `nvgRoundedRect` çağrısı artık `-1` durumunda tema değerine (`mTheme->mButtonCornerRadius`, `mFontSize` desenine benzer şekilde) düşen `cr` değişkenini kullanıyor (src\button.cpp:120-121); `save()`/`load()` da `cornerRadius` alanını serileştiriyor.
- `python\button.cpp` + `py_doc.h`: Python bağlamaları `cornerRadius`/`setCornerRadius` için eklendi ve gereken docstring girdileri yazıldı.

Not: `ext/eigen`, `ext/glfw`, `ext/nanovg`, `ext/pybind11` alt modülleri mevcut olmadığı için derleme/denetim (build) çalıştırılamadı; değişiklikleri derleyerek doğrulayamadım.