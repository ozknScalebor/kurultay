# TextBox sınıfında metin çizimi

`TextBox`, metnini doğrudan OpenGL çağrılarıyla değil, **NanoVG'nin metin API'si** üzerinden çizer. Ana çizim kodu `src/textbox.cpp` içindeki `TextBox::draw(NVGcontext *ctx)` metodunda toplanmıştır.

## Çizim sırası

### 1. Alt widget'ların çizimi
Önce `Widget::draw(ctx)` çağrılır; böylece varsa alt widget'lar çizilir.

### 2. Arka plan ve kenarlık
- `nvgBoxGradient(ctx, ...)`: Arka plan (`bg`), odak (`fg1`) ve geçersiz biçim (`fg2`) için üç `NVGpaint` üretilir.
- `nvgBeginPath(ctx)` + `nvgRoundedRect(ctx, ...)`: Yuvarlatılmış dikdörtgen yolu oluşturulur.
- `nvgFillPaint(ctx, ...)` + `nvgFill(ctx)`: Dolgu uygulanır.

Dolgu seçimi duruma bağlıdır:
- Düzenlenebilir **ve** odak varsa: geçerli biçimde `fg1`, geçersiz biçimde `fg2` (kırmızımsı).
- Spinnable ise ve fare basılıysa: `fg1`.
- Diğer durumlarda: `bg`.

### 3. Metnin ölçülmesi
`TextBox::preferredSize(NVGcontext *ctx)` metin çizmez; yalnızca boyut hesaplar:
- Değer metni (`mValue`) ve metinsel birim (`mUnits`) için `nvgTextBounds(ctx, 0, 0, ..., nullptr, nullptr)`.
- Birim bir görsel ise (`mUnitsImage`) `nvgImageSize(ctx, mUnitsImage, &w, &h)`.
- Spinner için sabit `14.f` genişlik payı.

### 4. Ana metnin çizimi
Metin, NanoVG'nin klasik yazı tipi API'siyle basılır:
- `nvgFontFace(ctx, "sans")`: Tema tarafından yüklenen normal yazı tipi.
- `nvgFontSize(ctx, fontSize())`: Yazı boyutu; `TextBox` kurucusunda ve `setTheme()` içinde `mTheme->mTextBoxFontSize` değerinden alınır.
- `nvgTextAlign(ctx, ...)`: `mAlignment` değerine göre yatay hizalama (varsayılan `Alignment::Center`) ve dikey ortalama.
- `nvgFillColor(ctx, ...)`: Tema metin rengi; widget'ın etkin/düzenlenebilir ve committed durumuna göre normal veya devre dışı rengi seçilir.
- `nvgText(ctx, x, y, text, nullptr)`: Asıl metin çizimi.

Çizilen içerik duruma bağlıdır:
- `mCommitted == true` iken kalıcı değer olan `mValue` çizilir.
- Düzenleme sürerken geçici değer `mValueTemp` çizilir ve yatay kaydırma için `mTextOffset` uygulanır.

Metnin widget sınırları dışına taşmaması için `nvgIntersectScissor()` ile kırpma alanı oluşturulur ve işlem sonunda `nvgResetScissor()` çağrılır.

### 5. Düzenleme sırasında imleç ve seçim
Düzenleme yolunda ayrıca:
- `nvgTextBounds()`: Metnin sınırlarını ve satır yüksekliğini hesaplar.
- `nvgTextGlyphPositions()`: Gliflerin yatay konumlarını bulur; imleç ve seçim konumları ile gereken yatay metin kaydırması buna dayanır.
- İmleç ve seçim alanları `nvgBeginPath()`, `nvgRect()`, `nvgFillColor()` ve `nvgFill()` ile dikdörtgen olarak çizilir.

### 6. Birimler ve spinner simgeleri
- Metinsel birim (`mUnits`) önce `nvgTextBounds()` ile ölçülür, sonra sağa hizalanarak `nvgText()` ile çizilir.
- Birim bir görsel ise (`mUnitsImage`), `nvgImageSize()`, `nvgImagePattern()`, `nvgRect()`, `nvgFillPaint()` ve `nvgFill()` kullanılır.
- Spinnable durumundaki yukarı/aşağı oklar `"icons"` yazı tipiyle `nvgText()` ile çizilir. Boyutlandırmada `Widget::icon_scale()` kullanılır; bu fonksiyon `mTheme->mIconScale * mIconExtraScale` döndürür ve `TextBox` kurucusunda `mIconExtraScale` değeri `0.8f` olarak ayarlanır.

## Özet

TextBox'ta metin çiziminin temel fonksiyonları `nvgFontFace`, `nvgFontSize`, `nvgTextAlign`, `nvgFillColor` ve `nvgText`'tir; ölçüm için `nvgTextBounds`, glif konumları için `nvgTextGlyphPositions`, kırpma için `nvgIntersectScissor`/`nvgResetScissor` kullanılır. Arka plan ve simgeler de aynı NanoVG bağlamında, `nvg*` path/paint API'siyle çizilir.

**Doğrulama sınırı:** `ext/nanovg` alt modülü bu kopyada bulunmadığı için NanoVG'nin kaynak imzaları ve derleme/çalıştırma doğrulanamamıştır; yukarıdaki açıklama NanoGUI'nin `src/textbox.cpp` içindeki kullanımına ve NanoVG'nin bilinen API'sine dayanmaktadır.