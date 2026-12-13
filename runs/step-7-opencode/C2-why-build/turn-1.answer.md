En olası neden: **git submodule'ler eksik.** Kontrol ettim; `ext/eigen`, `ext/glfw`, `ext/nanovg`, `ext/pybind11` klasörleri tamamen boş (`git submodule status` çıktısında `-` işaretli, yani init edilmemişler). CMake zaten ilk adımda bunu yakalayıp duruyor — CMakeLists.txt:14-18 satırındaki kontrol şöyle bir hata verir:

> "The NanoGUI dependency repositories (GLFW, etc.) are missing! You probably did not clone the project with --recursive..."

**Çözüm** (proje kökünde):

```
git submodule update --init --recursive
```

Ardından CMake'i yeniden çalıştırın.

Bu submodule'ler bu bilgisayarda bulunamadığı için şunları doğrulayamadım: GLFW/nanovg kaynak kodunun gerçekten derlenip derlenmediği, eigen/pybind11 sürümlerinin CMake ile uyumu ve Python eklentisi hedefinin (`NANOGUI_BUILD_PYTHON`) çalışıp çalışmadığı. Yani submodule'leri indirdikten sonra başka bir hata çıkıp çıkmayacağını test edemiyorum; onları da yeniden oluşturmaya çalışmadım (talimat gereği).

Not: Sorun submodule'lerle çözülmezse, aldığınız hata mesajını paylaşın — örneğin bu eski sürüm minimum CMake 2.8.12 istiyor ama çok yeni derleyicilerde (MSVC 2022 vb.) başka uyumluluk hataları çıkabilir.