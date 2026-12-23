package cloud.haolo.care;

import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.scheduling.annotation.EnableScheduling;

@EnableScheduling
@SpringBootApplication
public class Care {
    public static void main(String[] args) { SpringApplication.run(Care.class,args); }
}
