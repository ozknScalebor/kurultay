Derleme iki nedenle patlıyor — ikisini de burada doğruladım:

1. **Alt modüller eksik.** `ext/glfw`, `ext/nanovg`, `ext/eigen`, `ext/pybind11` boş (`git submodule status` hepsinde `-` gösteriyor). CMakeLists.txt:14-17 bunu açıkça kontrol edip hata veriyor. Çözüm:
   ```
   git submodule update --init --recursive
   ```
   Not: `ext/eigen` için `eigenteam/eigen-git-mirror.git` URL'si arşivlenmiş durumda; çekemezseniz Eigen'i elle indirip `ext/eigen` içine koymanız gerekebilir.

2. **CMake sürümü çok yeni.** Proje `cmake_minimum_required(VERSION 2.8.12)` (CMakeLists.txt:1) istiyor; CMake 4.x bu uyumluluğu kaldırdı ve "Compatibility with CMake < 3.5 has been removed" hatası veriyor. Çözüm:
   - `-DCMAKE_POLICY_VERSION_MINIMUM=3.5` ile yapılandırın, **veya**
   - 1. satırı `cmake_minimum_required(VERSION 3.5)` yapın.

Bu makinede internet erişimi olmadığından alt modülleri çekemedim; bu yüzden CMake yapılandırmasının sonraki aşamalarını (GLFW/Eigen/pybind11 derlemesi) doğrulayamadım — eski pybind11/Eigen'ın güncel GCC ile ek sorun çıkarma ihtimali de var.