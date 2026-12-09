import java.io.*; import java.util.*;
public class FilterEngineCheck {
  public static void main(String[] a) throws Exception {
    long t0=System.currentTimeMillis(); FilterEngine e=new FilterEngine();
    String[] files={"el_adservers.txt","el_adservers_popup.txt","el_general.txt","easylist_popup.txt","ep_servers.txt","ubo_filters.txt","ubo_f2020.txt","ubo_badware.txt","ubo_privacy.txt","ubo_unbreak.txt","el_general_hide.txt"};
    for(String f:files){ int before=e.ruleCount(); try(BufferedReader r=new BufferedReader(new InputStreamReader(new FileInputStream(""+System.getProperty("lists","/tmp/lists")+"/"+f),"UTF-8"))){ e.addList(r);} System.out.println(f+": +"+(e.ruleCount()-before)); }
    System.out.println("reglas de red: "+e.ruleCount()+"  tiempo: "+(System.currentTimeMillis()-t0)+" ms");
    String[][] must={ // host, path, page, popup, esperado
     {"000491b06a.com","/x.js","olympusxyz.com","false","true"},
     {"11x11.com","/","olympusxyz.com","true","true"},      // destino de popup de la lista
     {"11x11.com","/","olympusxyz.com","false","false"},    // la regla es solo $popup
     {"sub.11x11.com","/","x.com","true","true"},
    };
    String[] okHosts={"olympusxyz.com","zonaolympus.gettocaboca.com","lector-mangas.lat","manhwaweb.com","api.manhwaweb.com","img.imolbl1.site","api.zerocomics.net","cdn.jsdelivr.net","fonts.googleapis.com","fonts.gstatic.com","www.google.com","accounts.google.com","challenges.cloudflare.com","static.cloudflareinsights.com","cdnjs.cloudflare.com","github.com","raw.githubusercontent.com","duckduckgo.com","discord.com","t.me","www.youtube.com","i.ytimg.com","cdn.discordapp.com"};
    int bad=0; for(String[] m:must){ boolean r=e.isBlocked(m[0],m[1],m[2],Boolean.parseBoolean(m[3])); if(r!=Boolean.parseBoolean(m[4])){bad++;System.out.println("FALLO "+Arrays.toString(m)+" → "+r);} }
    for(String h:okHosts){ for(boolean pop:new boolean[]{false,true}){ if(e.isBlocked(h,"/",pop?"olympusxyz.com":h,pop)||e.isBlocked(h,"/api/series/x","olympusxyz.com",pop)){bad++;System.out.println("FALSO POSITIVO "+h+" popup="+pop);} } }
    System.out.println("cosmética olympusxyz.com: "+e.cosmetic("olympusxyz.com").size()+" selectores; ejemplo: "+e.cosmetic("example.com").subList(0,3));
    long t1=System.nanoTime(); int n=0; for(int i=0;i<20000;i++){ if(e.isBlocked("cdn"+i+".example.com","/a/b.js","lector-mangas.lat",false)) n++; } System.out.println("20000 consultas: "+(System.nanoTime()-t1)/1000000+" ms");
    Runtime rt=Runtime.getRuntime(); System.gc(); System.out.println("memoria usada ≈ "+(rt.totalMemory()-rt.freeMemory())/1048576+" MB");
    System.out.println(bad==0?"MOTOR OK":"HAY FALLOS: "+bad); System.exit(bad==0?0:1);
  }
}
