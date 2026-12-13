package siparis;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

/** An order: its lines and the total, rounded to kuruş. */
public final class Siparis {
    private final List<Kalem> kalemler = new ArrayList<>();

    public Siparis ekle(Urun urun, int adet) {
        return ekle(urun, adet, 0);
    }

    public Siparis ekle(Urun urun, int adet, int indirimYuzde) {
        kalemler.add(new Kalem(urun, adet, indirimYuzde));
        return this;
    }

    public List<Kalem> kalemler() {
        return Collections.unmodifiableList(kalemler);
    }

    /** The total of the order in lira, rounded to two decimals. */
    public double toplam() {
        double t = 0;
        for (Kalem k : kalemler) t += k.tutar();
        return Math.round(t * 100) / 100.0;
    }

    /** The order summary as shown to the customer. */
    public String ozet() {
        StringBuilder sb = new StringBuilder();
        for (Kalem k : kalemler) {
            sb.append(String.format("%-12s x%-3d %8.2f TL%n", k.urun().ad(), k.adet(), k.tutar()));
        }
        sb.append(String.format("%-17s %8.2f TL", "Toplam", toplam()));
        return sb.toString();
    }
}
