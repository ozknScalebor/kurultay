## TextBox'ta Metin Çizimi

Metin çizimi, `src/textbox.cpp` içindeki `TextBox::draw(NVGcontext *ctx)` override'ında gerçekleşir (sınıfın beyanı `include/nanogui/textbox.h`, temel sınıf `include/nanogui/widget.h`). NanoGUI, `NVGcontext`'i asla dereference etmeyen opak bir tutamaç olarak kullanır (`include/nanogui/common.h`) ve tüm çizim NanoVG'nin metin API'siyle yapılır. Ana döngü `Screen::drawAll()` → `drawWidgets()` üzerinden widget ağacını gezer ve bu metoda ulaşır.

Kullanılan fonksiyonlar ve rolleri:

1. **Arka plan/kutu**: `Widget::draw(ctx)` çağrıldıktan sonra kutu `nvgBeginPath` + `nvgRoundedRect` ile çizilir, `nvgBoxGradient`/`nvgFill`/`nvgStroke` ile doldurulur. Köşe yarıçapı gibi değerler `mTheme`'ten gelir (`include/nanogui/theme.h`).

2. **Font ayarları**:
   - `nvgFontSize(ctx, ...)` — punto negatifse `mTheme->mTextBoxFontSize` kullanılır.
   - `nvgFontFace(ctx, "sans")` — font, `resources/` altındaki binary varlıklardan `resources/bin2c.cmake` ile derlenip kütüphaneye gömülüdür (çalışma zamanında dosya I/O yok).
   - `nvgTextAlign(ctx, ...)` — `TextBox::Alignment` (Left/Center/Right, `include/nanogui/textbox.h`) NVG hizalama bayraklarına çevrilir.

3. **Kırpma ve ölçüm**:
   - `nvgScissor` / `nvgIntersectScissor` ile metin kutu içine kırpılır.
   - `nvgTextBounds` ile metin genişliği ölçülür (yatay kaydırma/başlangıç ofseti hesabı için).
   - `nvgTextGlyphPositions` ile her glifin x konumu bulunur; imleç (caret) konumu ve seçim aralığı buna göre hesaplanır.

4. **Asıl metin çizimi**: `nvgFillColor(ctx, ...)` + `nvgText(ctx, x, y, metin)` — düzenleme modundaysa `mValueTemp`, aksi halde `mValue` çizilir; değer boşsa `mPlaceholder` daha soluk renkte (`mTheme->mDisabledTextColor`) çizilir. `mUnits` metni ve `mUnitsImage` da aynı geçitte çizilir.

5. **İmleç ve seçim**: İmleç dikey çizgisi path API'siyle (`nvgBeginPath`, `nvgMoveTo`, `nvgLineTo`, `nvgStrokeColor`, `nvgStroke`), seçim vurgusu ise `mTheme->mSelectionColor` ile doldurulan bir dikdörtgen olarak çizilir.

Renk/font metriklerinin tümü `Theme` üzerinden gelir ve temalar widget ağacında yukarıdan aşağıya yayılır. Python tarafı (`python/textbox.cpp`) yalnızca `setAlignment`, `setFontSize`, `setFormat` gibi özellikleri bağlar; çizimin tamamı C++ katmanında kalır.