Yapılan değişiklikler:

- `include/nanogui/button.h:87-93`
  - `cornerRadius()` ve `setCornerRadius(int)` metotları eklendi.
  - Negatif değer, tema varsayılanını kullanma anlamına geliyor.
- `include/nanogui/button.h:166-167`
  - `mCornerRadius` üyesi eklendi.
- `src/button.cpp:19-23`
  - Varsayılan değer `-1` olarak ayarlandı; böylece mevcut `Theme::mButtonCornerRadius` davranışı korunuyor.
- `src/button.cpp:120-153`
  - Üç `nvgRoundedRect` çağrısı da artık düğmeye özel etkin yarıçapı kullanıy