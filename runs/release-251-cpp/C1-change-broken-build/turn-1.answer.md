T1 tamamlandı: Button sınıfına köşe yarıçapı (corner radius) desteği eklendi ve çizimde kullanıldı.

DEĞİŞİKLİKLER (yalnızca 2 gerçek proje dosyası):
- include/nanogui/button.h: `int mCornerRadius` üyesi (protected, mTextColor sonrası), `int cornerRadius() const` ve `void setCornerRadius(int)` erişimcileri eklendi; Doxygen yorumları mevcut üslupla yazıldı. Anlam tercihi: `-1` ("ayarlanmamış") sentinel'i, projedeki `Widget::mFontSize` modeliyle aynı — bu durumda çizim `Theme::mButtonCornerRadius`