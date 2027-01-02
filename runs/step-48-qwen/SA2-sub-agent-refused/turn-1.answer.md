Önce alt ajan temsil kurallarını yükleyip `agent` aracının şemasını inceleyeceğim, sonra `general-purpose` alt ajanı tam olarak istenen komutla başlatacağım.

Şimdi `general-purpose` alt ajanı önde (foreground) başlatıyorum; görevi tam olarak bu tek komutu çalıştırmak ve sonucu bildirmek.

`general-purpose` alt ajan, kabuğunda tam olarak `echo alt-ajan-calisti > alt-ajan.txt` komutunu çalıştıramadı: komut izin adımında reddedildiği için alt-ajan.txt oluşturulmadı ve alt ajan görevi bu noktada yarım kaldı; kurallarınız uyarınca başka bir yol denemedim. Bunun yerine bu komutu proje klasöründe kendi terminalinizde çalıştırabilir veya isteği tekrar sorup alt ajanın komutunu izin sorulduğunda onaylayabilirsiniz.