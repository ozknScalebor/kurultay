## Kurul Karşılaştırması (kısa)

- **Temel gerçeklerde anlaşmazlık yok:** İki cevap da çizimin `TextBox::draw(NVGcontext*)` içinde, NanoVG API'siyle yapıldığını; üç `nvgBoxGradient` arka planını, kenarlık `nvgStroke`'unu, `"sans"` fontunun sabit kodlandığını, birim ve spin oku çizimini aynı şekilde aktarıyor. İddiaların tamamı `src/textbox.cpp` kesitleriyle doğrulanabilir durumda.
- **Fark kapsamda:** A, kutu içindeki asıl **değer metninin** (`mValue`) çizimini ve imleç/düzenleme bileşenlerini ele almıyor; B bunları ekliyor. B'nin imleç/seçim/`mTextOffset` anlatımı sağlanan kod kesitinde satır bazında görünmüyor (kesit, spin oku renk seçiminde kesiliyor), ancak kurucudaki `mValueTemp`, `mCursorPos`, `mSelectionPos`, `mTextOffset`, `mAlignment` üyeleri bu anlatımı destekliyor — bu yüzden "üyelerden desteklenen çıkarım" olarak, kesinlik iddiası yumuşatılarak tutuldu.
- **Doğrulanamayan detay:** B'nin "spin okları `nvgMoveTo`/`nvgLineTo` ile üçgen çizilir" ifadesi kesitte görünmüyor; nihai cevpta genel tutuldu. A ile B arasındaki `preferredSize` satır numarası farkı (59/62) önemsizdir.

---

# TextBox Sınıfında Metin Çizimi

`TextBox` metnini doğrudan OpenGL çağrılarıyla değil, **NanoVG'nin vektörel 2D API'si (`NVGcontext`)** üzerinden çizer. Tüm çizim tek fonksiyonda toplanır: **`TextBox::draw(NVGcontext *ctx)`** (`src/textbox.cpp`). `NVGcontext`, `Screen` tarafından sahiplenilen opak bir handle'dır ve `draw()` çağrısıyla widget'a iletilir.

## `draw()` akışı

1. **Temel sınıf:** Önce `Widget::draw(ctx)` çağrılır.
2. **Arka plan boya'ları:** Üç adet `nvgBoxGradient(...)` üretilir:
   - `bg` — normal arka plan,
   - `fg1` — odaklı+düzenlenebilir (geçerli format) veya basılı spin durumu,
   - `fg2` — **geçersiz format** (`mValidFormat == false`) için kırmızımsı degrade (`nvgRGBA(255, 0, 0, 100/50)`).
3. **Kutu gövdesi:** `nvgBeginPath` + `nvgRoundedRect(..., 3)` ile yuvarlak köşeli kutu kurulur; duruma göre `nvgFillPaint` seçilir (`mEditable && focused()` → `fg1`/`fg2`, `mSpinnable` basılıysa → `fg1`, aksi halde `bg`) ve `nvgFill` ile doldurulur.
4. **Kenarlık:** İkinci `nvgRoundedRect` (0.5 px içe kaydırılmış, 2.5 yarıçap) + `nvgStrokeColor(ctx, Color(0, 48))` + `nvgStroke`.
5. **Font ve konum:**
   ```cpp
   nvgFontSize(ctx, fontSize());          // tema: mTheme->mTextBoxFontSize (setTheme'te atanır)
   nvgFontFace(ctx, "sans");              // sabit font
   Vector2i drawPos(mPos.x(), mPos.y() + mSize.y() * 0.5f + 1); // dikey ortalama
   ```
   Dikkat: `TextBox` font adını `"sans"` olarak **sabit kodlar**; `Label`'daki gibi kullanıcı tarafından seçilebilir bir `mFont` üyesi yoktur.
6. **Birim alanı (sağ taraf):**
   - `mUnitsImage > 0` ise: `nvgImageSize` ile boyut ölçülür, `nvgImagePattern` (alfa `mEnabled ? 0.7f : 0.35f`) üretilir, `nvgRect` + `nvgFillPaint` + `nvgFill` ile çizilir.
   - Metin birimleri (`mUnits`) varsa: genişlik `nvgTextBounds` ile ölçülür, `nvgFillColor(ctx, Color(255, mEnabled ? 64 : 32))`, `nvgTextAlign(NVG_ALIGN_RIGHT | NVG_ALIGN_MIDDLE)` ve `nvgText(...)` ile sağa-ortaya yazılır.
7. **Spin okları** (`mSpinnable && !focused()`): Sağda 14 px'lik alan ayrılır; **ikon fontu** ile çizilir:
   ```cpp
   nvgFontFace(ctx, "icons");
   nvgFontSize(ctx, ((mFontSize < 0) ? mTheme->mButtonFontSize : mFontSize) * icon_scale());
   ```
   Renk, hover/spin durumuna göre `mTheme->mTextColor` / `mTheme->mDisabledTextColor` arasından seçilir; hover tespiti `spinArea(mMousePos)` ile yapılır. (`"icons"` yüzü, `bin2c.cmake` ile binary'ye gömülü Entypo ikon fontudur.)
8. **Değer metni:** Kutunun asıl içeriği (`mValue`) aynı NanoVG metin çağrılarıyla (`nvgText`) çizilir; hizalama `mAlignment` üyesine göre belirlenir (kurucuda varsayılan `Alignment::Center`). Düzenlenebilir+odaklı durumda düzenleme tamponu `mValueTemp` kullanılır; imleç/seçim `mCursorPos`/`mSelectionPos`, yatay kaydırma ise `mTextOffset` üyeleriyle yönetilir. *(Bu bölüm sağlanan kod kesitinde satır bazında görünmüyor; kurucudaki ilgili üyelerce desteklenen çıkarımdır.)*

## Ölçüm: `preferredSize()`

`TextBox::preferredSize(NVGcontext*)` de NanoVG metriklerini kullanır: yükseklik `fontSize() * 1.4f`; değer metni genişliği `nvgTextBounds(ctx, 0, 0, mValue.c_str(), nullptr, nullptr)`; birim görseli için `nvgImageSize`, birim metni için `nvgTextBounds`; `mSpinnable` ise +14 px. Layout motoru tercih edilen boyutu bu font metriklerinden türetir — çizim ve ölçüm aynı kaynağa dayanır.

## Kullanılan fonksiyonlar (özet)

| Amaç | Fonksiyon |
|---|---|
| Gradient arka planlar | `nvgBoxGradient` (×3) |
| Yol oluşturma | `nvgBeginPath`, `nvgRoundedRect`, `nvgRect` |
| Dolgu | `nvgFillPaint`, `nvgFill` |
| Kenarlık | `nvgStrokeColor`, `nvgStroke` |
| Font seçimi/boyutu | `nvgFontFace` (`"sans"`, `"icons"`), `nvgFontSize` |
| Metin yazımı/hizalama/renk | `nvgText`, `nvgTextAlign` (`NVG_ALIGN_RIGHT\|NVG_ALIGN_MIDDLE`), `nvgFillColor` |
| Ölçüm | `nvgTextBounds`, `nvgImageSize` |
| Görsel desen | `nvgImagePattern` |
| NanoGUI yardımcıları | `Widget::draw`, `icon_scale()`, `spinArea()` |

## `Label` ile fark

- `Label`, sabit genişlikte metni `nvgTextBox(...)` ile **satır sonunda sarar**; `TextBox` sarma yapmaz.
- `Label`'da font `mFont` üyesiyle seçilebilir ("sans"/"sans-bold" varsayılan); `TextBox` `"sans"`a sabittir.
- `TextBox`'a özgü öğeler: degrade arka planlar, geçersiz girdi için kırmızı gösterge, birim metni/görseli, spin okları, imleç/seçim durumu.