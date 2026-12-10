# TextBox Sınıfında Metin Çizimi

`TextBox::draw(NVGcontext *ctx)` metodu `src/textbox.cpp` içinde tanımlı ve tüm çizim **NanoVG** fonksiyonları üzerinden yapılıyor. Akış şu şekilde:

## 1. Arka plan ve çerçeve
Metinden önce kutunun kendisi çiziliyor (`src/textbox.cpp:101-114`):
- `nvgFillPaint` + `nvgFill` — düzenlenebilir/odaklı durumda `fg1`/`fg2`, aksi halde `bg` boya noktalarıyla kutu dolgusu
- `nvgBeginPath` + `nvgRoundedRect` + `nvgStrokeColor` + `nvgStroke` — 2.5 yarıçaplı yuvarlatılmış köşeli çerçeve (`Color(0, 48)`)

## 2. Birim (units) göstergesi (`src/textbox.cpp:117-146`)
- `mUnitsImage > 0` ise: `nvgImageSize` ile boyut okunur, `nvgImagePattern` + `nvgFillPaint` + `nvgFill` ile görüntü sağ tarafa çizilir (aktifken 0.7, pasifken 0.35 alfa)
- Değilse `mUnits` metni varsa: `nvgTextBounds` ile genişliği ölçülür, `nvgFillColor(ctx, Color(255, mEnabled ? 64 : 32))` ile soluk renkte, `nvgTextAlign(NVG_ALIGN_RIGHT | NVG_ALIGN_MIDDLE)` + `nvgText` ile sağa yaslanarak çizilir

## 3. Spin okları (`mSpinnable && !focused()`, `src/textbox.cpp:151-182`)
- `nvgFontFace(ctx, "icons")` — **Entypo ikon fontu** ("sans" değil)
- `nvgFontSize(... * icon_scale())` — ikonlar için zorunlu `icon_scale()` çarpanı
- Yukarı/aşağı ok karakterleri `utf8(mTheme->mTextBoxUpIcon)` / `utf8(mTheme->mTextBoxDownIcon)` ile alınır (`mTheme->mTextBoxUpIcon` / `mTheme->mTextBoxDownIcon`), `nvgText` ile çizilir
- Hover/spin durumuna göre renk `mTheme->mTextColor` / `mTheme->mDisabledTextColor` arasında seçilir

## 4. Ana metnin hizalanması ve renklendirilmesi (`src/textbox.cpp:184-204`)
- `nvgFontFace(ctx, "sans")` + `nvgFontSize(ctx, fontSize())` — asıl metin **Roboto** ("sans") fontuyla çizilir
- `mAlignment`'a göre `nvgTextAlign` seçilir:
  - `Left` → `NVG_ALIGN_LEFT | NVG_ALIGN_MIDDLE`, `drawPos.x() += xSpacing + spinArrowsWidth`
  - `Right` → `NVG_ALIGN_RIGHT | NVG_ALIGN_MIDDLE`, sağdan birim alanı kadar içeriye kaydırılır
  - `Center` → `NVG_ALIGN_CENTER | NVG_ALIGN_MIDDLE`
- Metin rengi koşullu: `mEnabled && (!mCommitted || !mValue.empty()) ? mTheme->mTextColor : mTheme->mDisabledTextColor`

## 5. Kırpma (clipping) bölgesi (`src/textbox.cpp:206-210`)
```cpp
nvgSave(ctx);
nvgIntersectScissor(ctx, clipX, clipY, clipWidth, clipHeight);
```
Görünür metin alanı hesaplanırken birim genişliği (`unitWidth`), spin oku genişliği (`spinArrowsWidth = 14.f`) ve `xSpacing` dikkate alınır; taşan metin kırpılır.

## Not
Verilen bağlamda `src/textbox.cpp:210` sonrası görünmüyor; yani `mValue`'nun asıl `nvgText` çağrısıyla çizilmesi, imleç konumu hesabı ve `nvgRestore` kısmı buradan doğrulanamıyor. Ancak kurulumdan bellidir ki değer, kırpma bölgesi içinde `NVGcontext` metin fonksiyonlarıyla çiziliyor. (Bu fonksiyonların Python tarafındaki karşılıkları `python/nanovg.cpp:151-195`'te `FontSize`, `FontFace`, `TextAlign`, `Text`, `TextBounds` vb. olarak bağlanmıştır.)

Özetle kullanılan temel fonksiyonlar: `nvgFontSize`, `nvgFontFace`, `nvgTextAlign`, `nvgFillColor`, `nvgText`, `nvgTextBounds`, `nvgIntersectScissor`, `nvgSave`/`nvgRestore`, `nvgImageSize`/`nvgImagePattern`.