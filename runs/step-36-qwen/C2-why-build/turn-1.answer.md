Submodule klasörlerini ve CMake ayarlarını kontrol edip derlenememe nedenini netleştireyim.

ext klasöründe dizinler var ama boş olabilir; içlerini kontrol edeyim.

Submodule içleri boş çıktı. Git'in bu depoda ne sakladığına bakayım:

ext/glad ve ext/coro git ağacında var ama diskte boş görünüyor. Biraz daha derin bakayım:

Git status temiz diyor ama diskte dosya yok gibi — doğrudan tek dosyayı test edeyim:

İlk kontrol komutum hatalıydı (komut zinciri kırıldı) — glad aslında dolu. Her dizini tek tek kontrol edeyim:

Sebep net: **4 git submodule'ünün kodları bu klasörde yok** — `ext/nanovg`, `ext/glfw`, `ext/eigen` ve `ext/pybind11` dizinleri bomboş. NanoGUI bunlar olmadan derlenemez.

## Neden derlenmez

1. **CMake daha ilk adımda duruyor.** `CMakeLists.txt` başındaki kontrol (satır 16–21):
   ```cmake
   if (NOT IS_DIRECTORY "${CMAKE_CURRENT_SOURCE_DIR}/ext/glfw/src")
     message(FATAL_ERROR "The NanoGUI dependency repositories (GLFW, etc.) are missing! ...")
   endif()
   ```
   `ext/glfw/src` olmadığı için configure aşaması bu FATAL_ERROR ile biter; derleme daha başlamaz.

2. **Kaynak dosyalar doğrudan bu klasörlere referans veriyor.** `ext/nanovg/src/nanovg.c` nanogui kütüphanesine dahil ediliyor, include yolları `ext/glfw/include` ve `ext/nanovg/src`; Python eklentisi için `ext/pybind11/include` ve `ext/pybind11/tools` gerekiyor.

3. Buna karşılık **`ext/glad` ve `ext/coro` yerinde** (bunlar submodule değil, depoda duruyor) — yani sorun sadece 4 submodule'de. Bu, projenin `--recursive` olmadan klonlanmış olmasının tipik sonucu; `.gitmodules`'a göre eksik olanlar: `wjakob/nanovg`, `wjakob/glfw`, `eigenteam/eigen-git-mirror` (Eigen) ve `pybind/pybind11`.

## Kendi makinenizde çözüm

Proje kökünde:
```
git submodule update --init --recursive
```
Sonra normal CMake akışı (örn. `cmake -G "Visual Studio ..." ..` + derleme). Eğer kendi bilgisayarınızda `ext\glfw\src` klasörü de boşsa, derlenmeme nedeninizin bu olduğundan emin olabilirsiniz.

## Bu ortamda doğrulayamadıklarım

Kurultay kuralları gereği internetten indirme yapmadığım için submodule'leri burada tamamlayamadım; dolayısıyla CMake configure ve gerçek derlemeyi çalıştırıp test edemedim. Diğer olası engeller (CMake sürümü, derleyicinin C++11/14 desteği, Python kurulumu) ancak submodule'ler indirildikten sonra anlamlı olur — Python eklentisi bulunamazsa CMake zaten onu otomatik kapatıp uyarı veriyor, o tek başına engel değil.