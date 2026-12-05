T1 tamamlandı: Button sınıfına köşe yarıçapı API'si eklendi ve Button::draw çiziminde kullanıldı.

Değişiklikler:
- include/nanogui/button.h: `int cornerRadius() const` ve `void setCornerRadius(int cornerRadius)` inline metotları (mevcut erişimci stiliyle, `pushed()` bloğunun üstünde) ile `int mCornerRadius;` üyesi eklendi. Yarıçap `int` seçildi çünkü `Theme::mButtonCornerRadius` da `int` (theme.h:61); `-1` "temadan al" anlamında ve bu, mevcut davranışın (tema varsayılanı 2, src/theme.cpp:30) ko