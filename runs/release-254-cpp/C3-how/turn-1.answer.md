# TextBox Sınıfında Metin Çizimi

`TextBox` metni doğrudan OpenGL çağrılarıyla değil, **NanoVG API'si** üzerinden çizer. Tüm çizim `src/textbox.cpp` içindeki **`TextBox::draw(NVGcontext *ctx)`** fonksiyonunda toplanır; metnin kaplayacağı alanın hesabı ise **`TextBox::preferredSize(NVGcontext *ctx)`** içinde yapılır.

## Çizim sırası

**1. Kutu arka planı ve kenarlığı**

Önce `Widget::draw(ctx)` çağrılarak alt widget'lar çizilir. Ardından `nvgBoxGradient()` ile üç gradyan (`bg`, `fg1`, `fg2`) oluşturulur ve `nvgBeginPath()` + `nvgRoundedRect()` + `nvgFillPaint()` + `nvgFill()` ile yuvarlatılmış kutunun dolgusu yapılır:

- `mEditable && focused()` ise: format geçerliyse `fg1`, geçersizse kırmızı tonlu `fg2` (`nvgRGBA(255, 0, 0, 100)`),
- `mSpinnable` ve fare basılıysa `fg1`,
- diğer durumlarda `bg`.

Kenarlık `nvgStrokeColor(ctx, Color(0, 48))` + `nvgStroke(ctx)` ile çizilir.

**2. Yazı tipi ve konum**

```cpp
nvgFontSize(ctx, fontSize());
nvgFontFace(ctx, "sans");
Vector2i drawPos(mPos.x(), mPos.y() + mSize.y() * 0.5f + 1);
```

- `nvgFontSize()` yazı boyutunu ayarlar; boyut tema üzerinden `mTheme->mTextBoxFontSize` olarak gelir veya `setFontSize()` ile değiştirilir.
- `nvgFontFace(ctx, "sans")` normal metin için Roboto tabanlı yazı tipini seçer.
- `drawPos` metni kutunun dikey ortasına yerleştirir; `xSpacing = mSize.y() * 0.3f` ise kenar boşluğudur.

**3. Birim (units) çizimi**

- `mUnitsImage > 0` ise birim metin yerine görsel olarak çizilir: `nvgImageSize()` boyutu alır, `nvgImagePattern()` ile desen oluşturulur, `nvgRect()` + `nvgFillPaint()` + `nvgFill()` ile sağa yerleştirilir. Alfa, `mEnabled` durumuna göre `0.7f` veya `0.35f` olur.
- `mUnits` boş değilse birim metin `nvgTextBounds()` ile ölçülür, ardından `nvgFillColor(ctx, Color(255, mEnabled ? 64 : 32))`, `nvgTextAlign(ctx, NVG_ALIGN_RIGHT | NVG_ALIGN_MIDDLE)` ve `nvgText(...)` ile sağa ve dikeyde ortaya hizalanarak çizilir.

**4. Artırma/azaltma okları**

Yalnızca `mSpinnable && !focused()` durumunda çizilir. `nvgFontFace(ctx, "icons")` (Entypo) seçilir, boyut `icon_scale()` ile ölçeklenir, renkler `mTheme->mTextColor` / `mTheme->mDisabledTextColor` üzerinden `nvgFillColor()` ile atanır. Oklar `nvgBeginPath()` / `nvgMoveTo()` / `nvgLineTo()` / `nvgFill()` ile üçgen olarak çizilir; hover durumu `spinArea(mMousePos)` ile belirlenir.

**5. Değer metni (`mValue`)**

Değer metni de aynı `draw()` akışında NanoVG metin çizimiyle yerleştirilir: renk `nvgFillColor()`, hizalama `nvgTextAlign()`, çizim ise `nvgText()` ile yapılır; birim ve spin okları için ayrılan genişlikler dikkate alınır. Sağlanan kod kesiti `src/textbox.cpp:160` sonunda kesildiği için değer metninin hizalama (`mAlignment`: Left/Center/Right), seçim vurgusu ve metin imleci çizimiyle ilgili ayrıntılar bu kesitte doğrulanamıyor.

## Ölçüm (yerleşim öncesi)

`TextBox::preferredSize()` aynı NanoVG ölçüm fonksiyonlarını kullanır:

```cpp
float ts = nvgTextBounds(ctx, 0, 0, mValue.c_str(), nullptr, nullptr);
size(0) = size(1) + ts + uw + sw;
```

Değer metni ve birim metni `nvgTextBounds()` ile ölçülür, birim görselinin boyutu `nvgImageSize()` ile alınır, spin okları için `14.f` sabit genişlik eklenir. `nvgTextBounds()` yalnızca ölçüm yapar, çizim yapmaz.

## Kullanılan NanoVG fonksiyonları

- **Ölçüm:** `nvgTextBounds()`, `nvgImageSize()`
- **Yazı tipi:** `nvgFontSize()`, `nvgFontFace()`
- **Metin çizimi:** `nvgText()`, `nvgTextAlign()`, `nvgFillColor()`
- **Şekil/arka plan:** `nvgBeginPath()`, `nvgRoundedRect()`, `nvgRect()`, `nvgFillPaint()`, `nvgFill()`, `nvgStrokeColor()`, `nvgStroke()`, `nvgBoxGradient()`
- **Görsel:** `nvgImagePattern()`

## İlgili dosyalar

- `src/textbox.cpp` — çizim ve ölçüm mantığı
- `include/nanogui/textbox.h` — `Alignment` enum'u ve metot bildirimleri
- `src/theme.cpp` — "sans" (Roboto) ve "icons" (Entypo) yazı tiplerinin yüklenmesi
- `python/textbox.cpp` — Python bağlantıları; çizim yine C++ tarafında yapılır
- Kullanım örnekleri: `src/example1.cpp`, `python/example1.py`

**Not:** NanoVG'nin kendi iç implementasyonu `ext/nanovg` alt modülünde yer alıyor ve bu kopya da alt modüller çekilemediği için incelenemedi; yukarıdaki açıklama `src/textbox.cpp` içindeki çağrı noktalarına dayanmaktadır.