T1 tamamlandı: Button sınıfına köşe yarıçapı API'si eklendi ve çizimde kullanıldı.

Değişiklikler:
- include/nanogui/button.h: `int cornerRadius() const` ve `void setCornerRadius(int)` getter/setter'ları ile korumalı `int mCornerRadius` üyesi eklendi; Doxygen yorumlarıyla belgelendi. Anlam (testle sabitlendi): **-1 = temadan miras** (`mTheme->mButtonCornerRadius`), bu sınıftaki `mFontSize == -1` kalıbını izler; varsayılan değer -1.
- src/button.cpp: kurucu başlatma listesine `mCornerRadius(-1)`;