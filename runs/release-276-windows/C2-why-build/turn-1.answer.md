## Finding

**Ana neden (kesin):** Bu kopyada bağımlılık alt modülleri (`ext/glfw`, `ext/nanovg`, `ext/eigen`, `ext/pybind11`) boş; içleri okunabilir kod yok. `CMakeLists.txt:14-18` bu yüzden yapılandırmayı daha başlamadan `FATAL_ERROR` ile kesiyor: *"The NanoGUI dependency repositories (GLFW, etc.) are missing! ... git submodule update --init --recursive"*. `.gitmodules:1-13` bu dört bağımlılığı tanımlıyor; `ext/glfw/src`, `ext/nanovg/src/nanovg.c` (`CMakeLists.txt:313`), `ext/eigen` (`CMakeLists.txt:225-228`) ve `ext/pybind11/tools` (`CMakeLists.txt:444`) eksik olmadan derleme mümkün değil.

**Diğer olası nedenler (kullanıcının makinesine göre):**

1. **CMake sürümü (yüksek olasılık):** `CMakeLists.txt:1` ve `resources/bin2c.cmake:1` `cmake_minimum_required(VERSION 2.8.12)` kullanıyor. CMake 4.x bu uyumluluğu tamamen kaldırdı ("Compatibility with CMake < 3.5 has been removed") → yapılandırma hata verir; CMake 3.27+ sadece uyarı üretir.
2. **Windows 32-bit derleyici:** `docs/compilation.rst:35-41` "32 bit Windows builds are /not/ supported" diyor; VS ≥ 2015 **Win64** jeneratörü gerekiyor (`README.rst:60-62`).
3. **Python eklentisi:** `CMakeLists.txt:440-454` `find_package(PythonLibsNew)` ile pybind11'in araçlarını arıyor; bulunamazsa eklenti sessizce kapatılıyor ("NanoGUI: not building the Python plugin!"). Eski pybind11 + Python 3.12/3.13 tespit sorunları da olası.
4. **Linux eksik kütüphaneler:** `CMakeLists.txt:249-257` X11 ailesi kütüphaneleri (`GL Xxf86vm Xrandr Xinerama Xcursor Xi X11`) gerektiriyor; `README.rst:181-197` paket listelerini veriyor.
5. **Derleyici:** C++11/14 yetenekli derleyici şart (`CMakeLists.txt:125-136`).

**Doğrulama sınırı:** Bu oturumda `run_command` aracı yok ve alt modüller ağ üzerinden getirilemiyor; bu yüzden `cmake -S . -B build ...` komutunu çalıştıramadım. Tanı, dosya sistemi ve CMake mantığı incelemesine dayanıyor (yukarıdaki satır referansları).

## Goal

Alt modüllerin eksik olması nedeniyle yapılandırma aşamasında duran derlemeyi, uygun CMake/derleyici/Python kurulumuyla uçtan uca geçerli hale getirmek; yalnızca C++ hedefi gerekiyorsa Python eklentisini opsiyonel tutmak.

## Steps

1. **Bağımlılıkları yerine koy (asıl düzeltme):** Depoda `git submodule update --init --recursive` çalıştırılacak (ağ erişimi gerekir; bu ortamda yapılamıyor). Doğrulama: `ext/glfw/src`, `ext/nanovg/src/nanovg.c`, `ext/eigen/Eigen`, `ext/pybind11/tools/FindPythonLibsNew.cmake` mevcut olmalı. Alternatif: `git clone --recursive` ile yeniden klonlama (`README.rst:177-179`).
2. **CMake uyumluluğu (gerekirse):** `CMakeLists.txt:1` ve `resources/bin2c.cmake:1` satırlarındaki `cmake_minimum_required(VERSION 2.8.12)` değerini `3.5` (veya `3.10`) seviyesine çıkarmak; CMake 4.x'in "compatibility removed" hatasını giderir, kullanılmaya devam eden bir sembol/bağımlılık bırakmaz.
3. **Yapılandırma seçeneklerini netleştirmek:** Yalnızca C++ kitaplığı gerekiyorsa `-DNANOGUI_BUILD_PYTHON=OFF` (ve istenirse `-DNANOGUI_BUILD_EXAMPLE=OFF`) ile geçici olarak Python eklentisini devre dışı bırakmak; böylece pybind11/Python tespit sorunu derlemeyi bloklamaz.
4. **Windows'ta jeneratör/derleyici seçimi:** `cmake -G "Visual Studio 17 2022 Win64" -A x64 ...` gibi 64-bit bir jeneratör kullanmak (`docs/compilation.rst:35-41`); 32-bit hedeflerde `CMakeLists.txt:106-111` yalnızca uyarı düzeyinde kalır, desteklenmez.
5. **Linux bağımlılıkları:** `apt-get install cmake xorg-dev libglu1-mesa-dev` (README) ve Python için `python3-dev` kurmak; `CMakeLists.txt:249-257` bağlantı hatalarının kaynağı burasıdır.
6. **Python eklentisi isteniyorsa:** pybind11 alt modülünün güncel sürümünü ve hedef Python sürümünü eşleştirmek; `NANOGUI_PYTHON_VERSION` değişkenini `CMakeLists.txt:32` üzerinden vermek (docs/compilation.rst:109-121).

## Checks

- `cmake -S . -B build -DCMAKE_BUILD_TYPE=Debug && cmake --build build --config Debug -j 4` (projenin yapılandırılmış doğrulama komutu) — bu ortamda alt modüller ve `run_command` olmadığı için çalıştırılamadı; kullanıcı makinesinde ilk çalıştırılacak komut budur.
- Alt modül kontrolü: `dir ext\glfw\src`, `dir ext\nanovg\src\nanovg.c`, `dir ext\eigen\Eigen`, `dir ext\pybind11\tools`.
- Python eklentisi etkinse: derleme sonrası `python -c "import nanogui; print(nanogui.__file__)"` ile modülün içe aktarılabilmesi.
- Stil: `resources/check-style.sh` ile değişen dosyaların kontrolü (yalnızca CMake satırları değişirse etkisi yok).

## Risks and open questions

- Kesin teşhis için **kullanıcının gerçek hata çıktısı** gerekiyor; yukarıdaki nedenler "bu kopyada doğrulanan" (eksik alt modüller) ile "kullanıcının ortamına bağlı olası" nedenlerdir.
- CMake minimum sürümünü yükseltmek, bu bakım modundaki upstream deposundan sapma yaratır; yalnızca CMake 4.x kullanıcıları için gerekli.
- Alt modüllerin getirilmesi ağ erişimi gerektirir; bu ortamda "transport 'https' not allowed" nedeniyle yapılamadı, dolayısıyla derleme burada doğrulanamadı.
- Python 3.12+ için eski pybind11'in `FindPythonLibsNew` modülü yetersiz kalabilir; bu durumda eklenti kapatılır (hata değil, uyarı) ve C++ hedefleri yine derlenir.