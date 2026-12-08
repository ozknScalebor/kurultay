# TextBox'ta Metin Çizimi

`TextBox::draw(NVGcontext *ctx)` metodu (`src/textbox.cpp`, ~89. satırdan itibaren) tüm çizimi **NanoVG 2D vektör grafik API'si** üzerinden yapar. Akış adım adım şöyledir:

## 1. Arka Plan ve Kenarlık
- Metin alanının zemini `nvgFillPaint` + `nvgFill` ile boyanır. Hangi boya kullanılacağı duruma göre seçilir:
  - Düzenlenebilir ve odaklıysa: `fg1` / `fg2` (`mValidFormat`'a göre — geçersiz girdi farklı renkte gösterilir)
  - Döndürülebilir (`mSpinnable`) ve basılıyken: `fg1`
  - Diğer durumlarda: `bg` (`nvgBoxGradient` ile oluşturulan gradyan)
- Kenarlık: `nvgBeginPath` → `nvgRoundedRect(ctx, mPos.x() + 0.5f, mPos.y() + 0.5f, mSize.x() - 1, mSize.y() - 1, 2.5f)` → `nvgStrokeColor(ctx, Color(0, 48))` → `nvgStroke`

## 2. Yazı Tipi Ayarı
```cpp
nvgFontSize(ctx, fontSize());
nvgFontFace(ctx, "sans");
```
- `fontSize()` temel `Widget` sınıfından gelir (`include/nanogui/widget.h`); negatifse tema varsayılanı (`mTheme->mButtonFontSize`) kullanılır.
- Metin dikey ortalanır: `Vector2i drawPos(mPos.x(), mPos.y() + mSize.y() * 0.5f + 1)`.

## 3. Birim (Units) Etiketi
- `mUnitsImage > 0` ise: `nvgImageSize` ile boyut ölçülür, `nvgImagePattern` + `nvgFillPaint` + `nvgFill` ile görsel sağ tarafa çizilir.
- Metin birimi varsa (`mUnits`): genişlik `nvgTextBounds` ile ölçülür, sonra `nvgTextAlign(ctx, NVG_ALIGN_RIGHT | NVG_ALIGN_MIDDLE)` ve `nvgText(...)` ile sağ kenara çizilir.

## 4. Spin Okları (yalnızca `mSpinnable && !focused()`)
- `"icons"` font yüzüne geçilir (`nvgFontFace(ctx, "icons")`), boyut `icon_scale()` ile ölçeklenir — bu, `widget.h` dokümantasyonunda tanımlanan zorunlu ikon çizim desenidir.
- Yukarı/aşağı oklar `mTheme->mTextBoxUpIcon` ve `mTheme->mTextBoxDownIcon` ikon kod noktaları `utf8()` yardımcı fonksiyonuyla (`include/nanogui/common.h`) UTF-8'e çevrilip `nvgText` ile çizilir.
- Hover/basılı durumuna göre renk `mTheme->mTextColor` / `mTheme->mDisabledTextColor` arasında seçilir.

## 5. Hizalama ve Renk
`mAlignment`'a göre `nvgTextAlign` ayarlanır ve `drawPos` kaydırılır:
- `Left` → `NVG_ALIGN_LEFT`, `drawPos.x() += xSpacing + spinArrowsWidth`
- `Right` → `NVG_ALIGN_RIGHT`
- `Center` → `NVG_ALIGN_CENTER`

Metin rengi:
```cpp
nvgFillColor(ctx, mEnabled && (!mCommitted || !mValue.empty()) ?
    mTheme->mTextColor : mTheme->mDisabledTextColor);
```

## 6. Kırpma (Clipping)
Taşan metnin widget sınırları dışına taşmaması için:
```cpp
nvgSave(ctx);
nvgIntersectScissor(ctx, clipX, clipY, clipWidth, clipHeight);
```
Kırpma dikdörtgeni spin okları ve birim etiketi alanını hariç tutacak şekilde hesaplanır (`clipX = mPos.x() + xSpacing + spinArrowsWidth - 1.0f` vb.).

## Notlar
- Gösterilen kod 210. satırda bitiyor; değerin kendisinin (`mValue`) kırpılan alana `nvgText` ile çizildiği, imleç/seçim vurgusunun ardından eklendiği ve `nvgRestore(ctx)` ile NanoVG durumunun geri alındığı **çıkarsanabilir** ancak bu kısım buradan doğrulanamıyor.
- Aynı NanoVG fonksiyonları (`FontSize`, `FontFace`, `TextAlign`, `Text`, `TextBounds`) Python tarafında `python/nanovg.cpp` içinde pybind11 ile sarmalanmıştır.
- Karşılaştırma için benzer desenler `src/checkbox.cpp` (başlık + ikon) ve `src/label.cpp` (`nvgTextBox` ile çok satırlı metin) içinde de görülür.