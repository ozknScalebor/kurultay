T1 tamamlandı: Button sınıfına köşe yarıçapı API'si eklendi ve çizimde kullanıldı.

Değişiklikler
- `include/nanogui/button.h`: yeni `int cornerRadius() const` ve `void setCornerRadius(int)` metotları, ayrıca `int mCornerRadius` üye değişkeni eklendi. Varsayılan değer `-1` olup "theme değerini kullan" anlamına gelir; `cornerRadius()` o an kullanılan efektif yarıçapı döndürür (theme atanmamışsa güvenli şekilde 0). Negatif değer verilmesi theme varsayılanına dönüşü sağlar.
- `src/button.cpp`: kurucu `mCornerRadius(-1)` ile başlatılıyor; `Button::draw()` artık `mTheme->mButtonCornerRadius` okumak yerine `cornerRadius()` sonucunu kullanıyor. Dolgu dikdörtgeninde eski `yarıçap - 1` iç boşluğu korundu (0'a kırpılarak), iki kenarlık çizgisi doğrudan yarıçapı kullanıyor. `PopupButton`/`ComboBox` gibi türetilmiş sınıflar `Button::draw()`'ı çağırdığı için davranış otomatik olarak aktarılıyor.

Doğrulama
- `.kurultay-scratch/check_button_corner_radius.py` yazıldı ve çalıştırıldı: başlık/uygulama üzerinde statik kontroller (API varlığı, üye, kurucu başlangıcı, `draw()` içindeki 3 `nvgRoundedRect` çağrısının yarıçapı kullanması, doğrudan theme okumasının kalkması) ve başlıktaki gerçek inline getter/setter gövdeleri çıkarılıp `g++ -std=c++11 -Wall -Wextra -Werror` ile derlenen küçük bir C++ programında somut değerlerle doğrulandı (theme 2 → 2, set(8) → 8, set(0) → 0, set(-1) → theme değeri, theme sonradan 5'e değişince 5, theme yokken güvenli 0). Tüm kontroller geçti.
- `cmake -S . -B build -DCMAKE_BUILD_TYPE=Debug && cmake --build build --config Debug -j 4` bu ortamda çalışmıyor ve bu değişiklikten bağımsız: CMake'in `< 3.5` uyumluluğunu kaldırması nedeniyle configure `cmake_minimum_required` üzerinde duruyor; ek bayrakla denendiğinde `CMakeLists.txt:15` boş submodule'ler (`ext/glfw`, `ext/nanovg`, `ext/eigen`, `ext/pybind11`) nedeniyle hata veriyor. Ortam/bağımlılıklar onarılmadı, bu yüzden tam derleme burada doğrulanamadı.

Notlar
- Serileştirme (`save`/`load`) bilinçli olarak değiştirilmedi; eski kayıtlı dosyaların yüklenebilirliği korunsun diye yeni alan eklenmedi.
- Python bağlama paritesi bu alt görev kapsamı dışında bırakıldı (paralel çalışan diğer iş için), `python/button.cpp` dosyasına dokunulmadı.