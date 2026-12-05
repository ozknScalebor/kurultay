## Finding

Proje derlenmiyor çünkü **git alt modülleri çekilmemiş**: `.gitmodules`'da tanımlı `ext/glfw`, `ext/nanovg`, `ext/eigen`, `ext/pybind11` dizinleri bu kopyada **boş** (list_dir ile doğrulandı). Depo `--recursive` olmadan klonlandığında tam olarak bu olur.

`CMakeLists.txt:14-18` bu durumu yakalayıp derleme daha **configure aşamasında** durur:

```cmake
if (NOT IS_DIRECTORY "${CMAKE_CURRENT_SOURCE_DIR}/ext/glfw/src")
  message(FATAL_ERROR "The NanoGUI dependency repositories (GLFW, etc.) are missing! ...")
endif()
```

Dört alt modülün hepsi gerçekten gerekiyor: `ext/glfw` → `add_subdirectory` (:81) + include yolu (:221,259); `ext/nanovg` → `ext/nanovg/src/nanovg.c` doğrudan derleniyor (:313); `ext/eigen` → `NANOGUI_EIGEN_INCLUDE_DIR` (:226); `ext/pybind11` → Python eklentisi include yolu (:461). Buna karşılık `ext/coro` ve `ext/glad` alt modül değildir ve içerikleri yerinde — sorun sadece 4 alt modülde.

## Goal

Kod değişikliği gerekmiyor; ortam tamamlanarak proje derlenebilir hâle gelmeli.

## Steps

1. Alt modülleri çek (ağ gerektirir):
   `git submodule update --init --recursive`
2. Yeniden derle:
   `cmake -S . -B build -DCMAKE_BUILD_TYPE=Debug && cmake --build build --config Debug -j 4`
3. Linux'ta hâlâ link/find hatası çıkarsa ikinci en yaygın neden eksik geliştirme paketleridir; `NANOGUI_EXTRA_LIBS` `GL Xxf86vm Xrandr Xinerama Xcursor Xi X11 pthread rt dl` ister (CMakeLists.txt:250-256) → `apt-get install cmake xorg-dev libglu1-mesa-dev`. Python eklentisi gerekmiyorsa `-DNANOGUI_BUILD_PYTHON=OFF` (Python yoksa CMake zaten uyarı verip eklentiyi kapatıyor, :446-450).

## Checks

- Adım 2'deki komut hatasız bitmeli; depoda test suite yok, başarılı derleme doğrulamanın kendisi.
- Configure çıktısında `NanoGUI: building the Python plugin.` görülmeli; GLFW/nanovg kaynaklarının derlendiği görünmeli.

## Risks and open questions

- Komut çalıştırma aracım olmadığı için hatayı birebir yeniden üretemedim; teşhis statik kanıtlara dayanıyor (4 alt modül dizini boş + :14'teki FATAL_ERROR). Ancak `ext/glfw/src` yokken configure'in geçmesi imkânsız olduğundan ilk hata budur.