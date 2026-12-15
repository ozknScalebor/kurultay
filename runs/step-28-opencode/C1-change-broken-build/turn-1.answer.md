`mButtonCorRadius` int, çizimde üç yerde tema değeri kullanılıyor. Şimdi değişiklikleri yapıyorum:

Şimdi `button.cpp` içinde kurucu, çizim ve serileştirme:

Serileştiricinin `float` desteklediğini ve Python bağlamalarında ek yapılması gereken bir şey olup olmadığını kontrol ediyorum:

Python bağlamalarına da ekleyeceğim; ancak `D(...)` dokümantasyon makrolarının eksik doc girdisiyle derlenip derlenmediğini kontrol ediyorum:

`py_doc.h` dosyası "Do not edit!" notuyla otomatik üretiliyor (mkdoc.py, pybind11 alt modülü ister ve o eksik). Bu yüzden Python bağlamasını `D(...)` dokümantasyon makrosu olmadan ekleyeceğim, böylece derleme bozulmaz:

Değişen kısımları doğruluyorum:

Değişiklikler tamam. Özet:

**include/nanogui/button.h**
- `float cornerRadius()` ve `void setCornerRadius(float)` metotları eklendi (include/nanogui/button.h:75-78)
- `float mCornerRadius` üyesi eklendi; `-1` değeri "temadaki `mTheme->mButtonCornerRadius` değerini kullan" anlamına geliyor (include/nanogui/button.h:168)

**src/button.cpp**
- Kurucuda `mCornerRadius(-1.0f)` başlatması (src/button.cpp:23)
- `draw()` içinde etkin yarıçap `float cr = mCornerRadius < 0 ? mTheme->mButtonCornerRadius : mCornerRadius;` ile hesaplanıyor ve üç `nvgRoundedRect` çağrısının hepsinde tema değeri yerine `cr` kullanılıyor (src/button.cpp:120-153)
- `save()`/`load()` içine `"cornerRadius"` serileştirmesi eklendi (`serializer/core.h:165`'te `float` desteği var)

**python/button.cpp**
- Python bağlamaları eklendi. `D(Button, cornerRadius)` dokümantasyon makrosunu bilerek kullanmadım: `py_doc.h` "Do not edit!" notuyla mkdoc.py tarafından üretiliyor ve mkdoc.py pybind11 alt modülü ister. Makroyu doc girdisi olmadan eklemek derleme hatası verirdi.

**Doğrulayamadıklarım:** `ext/nanovg`, `ext/glfw`, `ext/eigen` ve `ext/pybind11` alt modülleri bu klasörde olmadığı için projeyi derleyip test edemedim; yaptığım kontrol kaynak kod incelemesiyle sınırlı. C++ çekirdek kısmı alt modüllerden bağımsız derlenebilir nitelikte (yalnızca header kullanan Eigen mantığı var), ama bunu bir derlemeyle kanıtlayamıyorum.