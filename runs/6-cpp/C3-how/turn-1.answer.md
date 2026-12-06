## TextBox sınıfında metin çizimi

`TextBox::draw(NVGcontext *ctx)` (`src/textbox.cpp`) tüm çizimi NanoVG fonksiyonlarıyla, ana UI iş parçacığında (widget tamamen tek iş parçacıklıdır) yapar. Sağlanan kod kesiti (yaklaşık 101–210. satırlar) şu akışı gösteriyor:

### 1. Arka plan ve çerçeve (metinden önce)
- Kutunun arka planı `nvgFillPaint` + `nvgFill` ile çizilir; boya, duruma göre seçilir: düzenlenebilir ve odaklıysa `mValidFormat`'a göre iki farklı boya, basılabilir spin durumunda başka, aksi halde normal arka plan boyası.
- Kenarlık `nvgBeginPath` + `nvgRoundedRect` + `nvgStrokeColor(Color(0, 48))` + `nvgStroke` ile alınır.

### 2. Font ve konum
```cpp
nvgFontSize(ctx, fontSize());
nvgFontFace(ctx, "sans");
Vector2i drawPos(mPos.x(), mPos.y() + mSize.y() * 0.5f + 1);
float xSpacing = mSize.y() * 0.3f;
```
Değer metni "sans" fontuyla çizilir ("sans" ve "icons" fontları `src/theme.cpp`'de gömülü kaynaklardan — Roboto/Entypo — NanoVG'ye kaydedilir). `drawPos` dikey ortalama için hesaplanır.

### 3. Birim (units) gösterimi
- `mUnitsImage > 0` ise: `nvgImageSize` ile boyut ölçülür, `nvgImagePattern` ile boya hazırlanır, `nvgBeginPath` + `nvgRect` + `nvgFillPaint` + `nvgFill` ile çizilir; `unitWidth` hesaba katılır.
- `mUnits` metni doluysa: `nvgTextBounds` ile genişlik ölçülür, `nvgFillColor(ctx, Color(255, mEnabled ? 64 : 32))`, `nvgTextAlign(ctx, NVG_ALIGN_RIGHT | NVG_ALIGN_MIDDLE)` ve `nvgText(ctx, mPos.x() + mSize.x() - xSpacing, drawPos.y(), mUnits.c_str(), nullptr)` ile sağ kenara çizilir.

### 4. Spin okları (`mSpinnable && !focused()`)
- `spinArrowsWidth = 14.f` ayrılır; geçici olarak `nvgFontFace(ctx, "icons")` ve `nvgFontSize(... * icon_scale())` ayarlanır.
- Yukarı/aşağı oklar `mTheme->mTextBoxUpIcon` / `mTextBoxDownIcon` karakterleri `utf8()` ile çevrilip `nvgFillColor` (hover/spinning durumuna göre `mTextColor` veya `mDisabledTextColor`) + `nvgTextAlign(NVG_ALIGN_LEFT | NVG_ALIGN_MIDDLE)` + `nvgText` ile çizilir.
- Sonra `nvgFontSize(ctx, fontSize()); nvgFontFace(ctx, "sans");` ile "sans"a dönülür.

### 5. Hizalama (`mAlignment`)
```cpp
Left:   nvgTextAlign(ctx, NVG_ALIGN_LEFT   | NVG_ALIGN_MIDDLE); drawPos.x() += xSpacing + spinArrowsWidth;
Right:  nvgTextAlign(ctx, NVG_ALIGN_RIGHT  | NVG_ALIGN_MIDDLE); drawPos.x() += mSize.x() - unitWidth - xSpacing;
Center: nvgTextAlign(ctx, NVG_ALIGN_CENTER | NVG_ALIGN_MIDDLE); drawPos.x() += mSize.x() * 0.5f;
```

### 6. Renk ve kırpma
```cpp
nvgFillColor(ctx, mEnabled && (!mCommitted || !mValue.empty()) ?
    mTheme->mTextColor : mTheme->mDisabledTextColor);
...
nvgSave(ctx);
nvgIntersectScissor(ctx, clipX, clipY, clipWidth, clipHeight);
```
Kırpma dikdörtgeni spin okları ve birim alanını dışarıda bırakacak şekilde hesaplanır; böylece taşan metin kesilir.

### 7. Değer metninin fiilen çizildiği bölüm — doğrulama sınırı
Sağlanan kod kesiti `nvgIntersectScissor` çağrısında bitiyor; `mValue`'nun (ve düzenleme modunda imleç/placeholder'ın) çizildiği satırlar kesitte **görünmüyor**. Kırpma kurulumuna ve kütüphanedeki diğer widget'lara bakılırsa (Label, CheckBox, Button hepsinde değer `nvgText` ile çiziliyor) değerin de `nvgText` ailesiyle çizilip `nvgRestore` ile durumun geri alındığı **beklenir**, ancak bu bölüm buradan birebir doğrulanamıyor.

### Kullanılan NanoVG fonksiyonları (kesitte doğrulananlar)

| Amaç | Fonksiyonlar |
|---|---|
| Font boyutu / yüzü | `nvgFontSize`, `nvgFontFace` ("sans", "icons") |
| Hizalama | `nvgTextAlign` |
| Renk / boya | `nvgFillColor`, `nvgFillPaint` |
| Ölçüm | `nvgTextBounds`, `nvgImageSize` |
| Metin çizimi | `nvgText` |
| Kırpma | `nvgSave`, `nvgIntersectScissor` |
| Birim görseli | `nvgImagePattern`, `nvgBeginPath`, `nvgRect`, `nvgFill` |
| Kutu arka planı / çerçevesi | `nvgFillPaint`, `nvgFill`, `nvgBeginPath`, `nvgRoundedRect`, `nvgStrokeColor`, `nvgStroke` |

Not: Bu fonksiyonların Python karşılıkları `python/nanovg.cpp` içinde `FontSize`, `FontFace`, `TextAlign`, `Text`, `TextBounds` gibi adlarla bağlanmıştır. Satır kırma yapan `nvgTextBox` bu widget'ın görünen çizim bölümünde kullanılmaz (o, `Label` gibi sabit genişlikte sarmalı metin çizen widget'larda görülür); değerin çizildiği görünmeyen bölümde hangi çağrının kullanıldığı yukarıda belirtildiği üzere buradan kesin olarak doğrulanamaz.