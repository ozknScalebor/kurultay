Şimdi Button sınıfına metotları ekliyorum:

Şimdi constructor'da başlatıp çizimde kullanıyorum:

Parent'sız oluşturulabilme ihtimaline karşı constructor'ı null kontrolüyle güvenli hale getiriyorum:

Submodule'lar boş (eigen/nanovg/glfw kodu yok), dolayısıyla derleme yapılamıyor — bunu doğrulayamadığımı belirtiyorum. Değişiklikleri son bir kez gözden geçiriyorum:

Tamamlandı. Yapılan değişiklikler:

**include/nanogui/button.h**
- `cornerRadius()` / `setCornerRadius(int)` metotları (include/nanogui/button.h:75-78)
- `int mCornerRadius` üye değişkeni (include/nanogui/button.h:170)

**src/button.cpp**
- Constructor, tema varsa köşe yarıçapını `mTheme->mButtonCornerRadius` değerinden alıyor (src/button.cpp:24-25)
- `draw()` içindeki üç `nvgRoundedRect` çağrısı artık `mTheme->mButtonCornerRadius` yerine `mCornerRadius` kullanıyor (src/button.cpp:126, 148, 154)

Not: `ext/eigen`, `ext/nanovg`, `ext/glfw`, `ext/pybind11` submodule klasörleri boş olduğundan derleme çalıştırılamadı; bu yüzden değişiklikleri derleyerek doğrulayamadım, yalnızca kod incelemesi yaptım.