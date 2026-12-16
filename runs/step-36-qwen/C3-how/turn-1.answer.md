TextBox sınıfını inceleyip metin çiziminin nasıl yapıldığını anlatacağım. Önce ilgili dosyaları bulayım.

`draw()` içindeki ana satırların numaralarını da verebilmek için hızlıca konumları alayım.

Bir de fontların nerede yüklendiğini doğrulayayım:

Metin çizimi tamamen `TextBox::draw(NVGcontext *ctx)` içinde yapılıyor (`src/textbox.cpp:84`) ve tüm çizim NanoVG'nin `nvg*` fonksiyonlarıyla, tek satırlık metin olarak gerçekleştiriliyor. Akış şöyle:

## 1. Arka plan ve çerçeve (metinden önce)
- `nvgBoxGradient` ile dolgu boyaları, `nvgBeginPath` + `nvgRoundedRect` + `nvgFillPaint` + `nvgFill` ile kutu çizilir (satır 86–105); kenarlık için `nvgStrokeColor` + `nvgStroke` (107–112).

## 2. Yazı durumunun kurulması
- `nvgFontSize(ctx, fontSize())` ve `nvgFontFace(ctx, "sans")` (116–117).
- Dikey konum: `drawPos.y = mPos.y() + mSize.y()*0.5f + 1` (119); metin `NVG_ALIGN_MIDDLE` ile kutunun dikey ortasına çizilir.

## 3. Birim (units) etiketi — sağda
- `mUnitsImage > 0` ise ikon bir resim olarak: `nvgImageSize`, `nvgImagePattern`, `nvgRect`, `nvgFillPaint`/`nvgFill` (123–138).
- Yoksa metin olarak: `nvgTextBounds` ile genişlik ölçümü (140), `nvgFillColor`, `nvgTextAlign(NVG_ALIGN_RIGHT | NVG_ALIGN_MIDDLE)` ve `nvgText` (141–144).

## 4. Spin okları (spinnable + odak dışı)
- `nvgFontFace(ctx, "icons")` + `nvgFontSize(... * icon_scale())` ile Entypo ikon fontuna geçilir (153–154); yukarı/aşağı okları `nvgTextAlign(NVG_ALIGN_LEFT | NVG_ALIGN_MIDDLE)` + `nvgText` ile çizilir (160–175), sonra tekrar `nvgFontSize`/`nvgFontFace("sans")` (178–179).

## 5. Hizalama ve renk
- `mAlignment`'a göre `nvgTextAlign` LEFT/RIGHT/CENTER `| NVG_ALIGN_MIDDLE` (182–194); `drawPos.x` buna göre kaydırılır.
- `nvgFillColor`: aktif ve doluysa `mTheme->mTextColor`, aksi halde `mTheme->mDisabledTextColor` (197–199).

## 6. Kırpma
- `nvgSave` + `nvgIntersectScissor` ile görünebilir alan kırpılır (207–209), çizim sonunda `nvgRestore` (281).

## 7. Metnin kendisi — iki durum
- **Committed (düzenleme yok):** tek bir `nvgText` çağrısı; `mValue` boşsa `mPlaceholder` çizilir (214–216).
- **Düzenleme modu (`mCommitted == false`):**
  - `nvgTextBounds` ile satır yüksekliği (`lineh`) hesaplanır (220–223).
  - `nvgTextGlyphPositions` ile en fazla 1024 glifin x konumları alınır (226–229); bunlar `updateCursor`, `cursorIndex2Position`, `position2CursorIndex` yardımcılarıyla imleç/seçim konumuna çevrilir (333–391).
  - `mTextOffset` imleci görünür tutmak için otomatik kaydırma yapar (232–238).
  - `mValueTemp` `nvgText` ile çizilir, sonra sınırlar/glifler yeniden hesaplanır (245–253).
  - **Seçim vurgusu:** `nvgBeginPath` + `nvgRect` + `nvgFillColor(nvgRGBA(255,255,255,80))` + `nvgFill` (262–269).
  - **İmleç (caret):** `nvgBeginPath` + `nvgMoveTo`/`nvgLineTo` + `nvgStrokeColor(nvgRGBA(255,192,0,255))` + `nvgStrokeWidth(1.0)` + `nvgStroke` (271–280).

## Ek notlar
- `preferredSize` da metni ölçmek için `nvgTextBounds` kullanır (72, 79).
- `"sans"` ve `"icons"` font yüzleri, `Theme` kurucusunda `nvgCreateFontMem` ile gömülü Roboto ve Entypo TTF'lerinden yüklenir (`src/theme.cpp:83–88`); TextBox bunlara isimle başvurur.

Bir sınırlandırma: `ext/nanovg` alt modülü bu checkout'ta bulunmadığı için NanoVG'nin glifleri fiilen nasıl rasterize edip çizdiğinin iç işleyişini buradan doğrulayamadım — yukarıdaki liste TextBox'ın çağırdığı NanoVG arayüzlerini kapsıyor.