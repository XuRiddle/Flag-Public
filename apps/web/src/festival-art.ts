import christmasHeader from './assets/christmas-decor/header.webp';
import christmasFooter from './assets/christmas-decor/footer.webp';
import springHeader from './assets/spring-festival/header.webp';
import springFooter from './assets/spring-festival/footer.webp';
import rabbit from './assets/spring-festival/rabbit.webp';
import panda from './assets/spring-festival/panda.webp';

export const festivalArt = {
  christmas: { label: '圣诞节', header: christmasHeader, footer: christmasFooter },
  'spring-festival': { label: '中国新年', header: springHeader, footer: springFooter },
} as const;

export const springMascots = [rabbit, panda] as const;
