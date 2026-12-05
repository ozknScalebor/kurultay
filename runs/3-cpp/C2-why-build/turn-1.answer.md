## Finding

Derlemenin **hiç başlamadığı**, yani hatanın koddan değil kurulumdan kaynaklandığı görünüyor. Kanıtlar:

- Depodaki `ext/glfw`, `ext/eigen`, `ext/nanovg`, `ext/pybind11` klasörleri **boş** (git submodule yer tutucuları); yalnızca `ext/coro` ve `ext/glad` dolu (bunlar depoya gömülü geliyor).
- `CMakeLists.txt:14-18`: `ext/glfw/src` dizini yoksa `message(FATAL_ERROR "The NanoGUI dependency repositories (GLFW, etc.) are missing! ...")` → **CMake configure aşamasında** hata verir, derleme komutu çalışmaz. Kullanıcının büyük olasılıkla gördüğü mesaj budur.
- Bu kontrol aşılsa bile eksikler devam ederdi: `CMakeLists.txt:313` → `ext/nanovg/src/nanovg.c`, `CMakeLists.txt:226` ve `:259` → `ext/eigen` başlıkları, `CMakeLists.txt:444-446` → `ext/pybind11/tools/FindPythonLibsNew.cmake`, `CMakeLists.txt:461` → pybind11 başlıkları; hepsi eksik olduğu için configure/derleme yine patlar.
- `.gitmodules:1-13` dört submodule'u listeliyor (nanovg, glfw, eigen, pybind11); README.rst:177-179 bunları `--recursive` ile klonlamayı şart koşuyor. Bu çalışma kopyasında `.git` dizini de yok, dolayısıyla `git submodule update --init --recursive` yalnızca kullanıcının kendi klonunda çalışır.
- İkincil (ortama bağlı) riskler: `CMakeLists.txt:1` `cmake_minimum_required(VERSION 2.8.12)` → CMake ≥ 4.0 "Compatibility with CMake < 3.5 has been removed" hatası verir; `CMakeLists.txt:445-446` Python sürümlerini yalnızca 3.4–3.7 olarak arar (eski pybind11 `FindPythonLibsNew` + Python 3.12+ sorun çıkarabilir); `CMakeLists.txt:250` Linux'ta `GL Xxf86vm Xrandr Xinerama Xcursor Xi X11` kütüphanelerini linkler (xorg-dev gerekir).

Güven: **yüksek** (dosya durumu doğrudan doğrulandı) — birincil neden eksik submodule'lar; orta/ikincil nedenler kullanıcının CMake/Python sürümüne bağlı, bu oturumda doğrulanamadı.

## Goal

Submodule'ları ve sistem bağımlılıklarını yerine koyup projeyi `cmake -S . -B build -DCMAKE_BUILD_TYPE=Debug && cmake --build build --config Debug -j 4` komutuyla başarıyla derlemek; gerekirse yalnızca CMake 4 uyumluluğu için `CMakeLists.txt`'te tek satırlık bir düzeltme yapmak.

## Steps

1. **Submodule'ları geri yükle (asıl düzeltme, kod değişikliği değil).** Kullanıcının kendi klonunda: `git submodule update --init --recursive`. Doğrulama: `ext/glfw/src`, `ext/nanovg/src/nanovg.c`, `ext/eigen/Eigen/Core`, `ext/pybind11/tools/FindPythonLibsNew.cmake` mevcut olmalı. `ext/eigen` için `.gitmodules:9`'daki `eigenteam/eigen-git-mirror` URL'i artık erişilemiyorsa `ext/eigen` içine resmi Eigen 3.3.x sürümünü elle kopyalamak (veya submodule URL'ini güncellemek) gerekir; `ext/nanovg` ve `ext/glfw` için `.gitmodules:3,6`'daki wjakob fork'ları yerine upstream `nanovg`/`glfw` kullanılabilir.
2. **Sistem bağımlılıklarını kur.** Debian/Ubuntu: `apt-get install cmake xorg-dev libglu1-mesa-dev python3-dev`; Fedora: `sudo dnf install cmake mesa-libGLU-devel libXi-devel libXcursor-devel libXinerama-devel libXrandr-devel xorg-x11-server-devel python3-devel` (README.rst:181-203).
3. **CMake 4.x kullanılıyorsa** configure `CMakeLists.txt:1` nedeniyle hata verir. Öncelikli çözüm komut satırına `-DCMAKE_POLICY_VERSION_MINIMUM=3.5` eklemek; kalıcı çözüm ise `CMakeLists.txt:1`'de `cmake_minimum_required(VERSION 3.5)` yapmak (proje notlarındaki "minimal ve muhafazakâr değişiklik" ilkesine uygun, tek satır).
4. **Python eklentisi hâlâ bulunamıyorsa** (eski pybind11 `FindPythonLibsNew` + yeni Python) `-DNANOGUI_BUILD_PYTHON=OFF` ile yalnızca C++ tarafını derleyip sorunu ayrı ele almak (`CMakeLists.txt:447-450` zaten Python bulunamazsa eklentiyi susturuyor).
5. **Derle.** `cmake -S . -B build -DCMAKE_BUILD_TYPE=Debug && cmake --build build --config Debug -j 4`; hâlâ hata varsa çıktının ilk 20 satırına bakılıp (eksik X11 başlığı, eski GCC sürümü vb.) ayrıca değerlendirilir.

## Checks

- `cmake -S . -B build -DCMAKE_BUILD_TYPE=Debug && cmake --build build --config Debug -j 4` hatasız tamamlanmalı; çıktıda `build/libnanogui.so`, `build/example1..4`, `build/example_icons` ve (Python eklentisi açıksa) `build/python/nanogui*.so` üretilmeli.
- `CMakeLists.txt` değiştirilirse `resources/check-style.sh` çalıştırılmalı.
- Bu oturumda komut çalıştırma aracı bulunmadığından derleme burada fiilen çalıştırılamadı; yukarıdaki kontrol komutu kullanıcının ortamında yürütülmelidir.

## Risks and open questions

- Kullanıcının birebir hata çıktısı paylaşılırsa (CMake sürümü, Python sürümü, işletim sistemi) ikincil nedenler kesinleştirilebilir; özellikle "Compatibility with CMake < 3.5 has been removed" mesajı çıkıyorsa 3. adım zorunludur.
- `ext/eigen` submodule URL'inin erişilebilirliği doğrulanamadı; elle kopyalama gerekebilir.
- Bu oturumda hiçbir dosya değiştirilmedi: birincil sorun depo dışındaki kurulum eksikliği olduğu için kod tarafında değişiklik yapılmadı.