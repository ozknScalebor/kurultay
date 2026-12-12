Now I'll check the py_doc.h Button section to keep Python bindings consistent:

Now I'll make the changes. Header first:

Now the implementation — constructor, drawing, and serialization:

Now the Python bindings and doc strings:

Let me verify the final state of the changed code and check whether anything can be compiled given the missing submodules:

Tüm alt modüller boş (`ext/eigen`, `ext/glfw`, `ext/nanovg`, `ext/pybind11`), bu nedenle derleme mümkün değil. Şimdi değişikliğin tamamını inceleyeyim:

`Button` sınıfına köşe yarıçapı desteği eklendi. Değişiklikler:

- **include/nanogui/button.h** — `cornerRadius()` getter'ı, `setCornerRadius(int)` setter'ı ve `int mCornerRadius;` üyesi eklendi. `-1` değeri (varsayılan) tema değerine (`Theme::mButtonCornerRadius`) geri düşer; böylece `mFontSize` desenine uygun olarak mevcut davranış korunur.
- **src/button.cpp** — Kurucuda `mCornerRadius(-1)` ilklendi; `Button::draw` içinde efektif yarıçap (`cr`) hesaplanıp üç `nvgRoundedRect` çağrısında (dolgu + iki kenarlık) tema değeri yerine kullanıldı. Ayrıca `save`/`load` serileştirmesine `cornerRadius` anahtarı eklendi.
- **python/button.cpp + py_doc.h** — `cornerRadius`/`setCornerRadius` bağlamaları ve doküman dizeleri eklendi.

**Eksik alt modüller nedeniyle doğrulanamayanlar:** `ext/eigen`, `ext/glfw`, `ext/nanovg` ve `ext/pybind11` boş olduğundan (klasörler 0 dosya, `git submodule status` hepsinde `-` gösteriyor) projeyi derleyemedim. Bu yüzden şunları kontrol edilemedi:
- `button.cpp`'nin (Eigen ve NanoVG/GLAD başlıklarını içerdiği için) derleme/sözdizimi kontrolü
- Çizimin gerçekten doğru yuvarlatılmış köşelerle render edildiğinin görsel doğrulaması
- Python bağlamalarının derlenmesi (pybind11 yok)

Alt modüller `git submodule update --init` ile getirildikten sonra CMake derlemesiyle doğrulanmalı.