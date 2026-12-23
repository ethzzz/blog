package cloud.haolo.bi;

import com.fasterxml.jackson.databind.ObjectMapper;
import java.time.Duration;
import java.util.*;
import org.springframework.ai.openai.*;
import org.springframework.ai.openai.api.OpenAiApi;
import org.springframework.core.env.Environment;
import org.springframework.http.client.SimpleClientHttpRequestFactory;
import org.springframework.retry.support.RetryTemplate;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClient;

@Component
final class Planner {
    final String access;
    final OpenAiChatModel model;
    final ObjectMapper json;

    Planner(Environment env,ObjectMapper json) {
        this.json=json;
        access=env.getProperty("BI_ACCESS_KEY","").strip();
        String name=env.getProperty("MODEL_NAME","").strip();
        String key=env.getProperty("MODEL_API_KEY","").strip();
        String url=env.getProperty("MODEL_BASE_URL","").strip().replaceAll("/+$","");
        boolean live=!(name+key+url).isBlank();
        if((live||!access.isEmpty())&&access.length()<24)
            throw new IllegalArgumentException("私有实例需要至少 24 字符的 BI_ACCESS_KEY");
        if(!live) { model=null; return; }
        if(name.isEmpty()||key.isEmpty()||!url.matches("https?://[^?#@]+/v1"))
            throw new IllegalArgumentException("请配置模型名称、密钥和以 /v1 结尾的网关地址");
        var http=new SimpleClientHttpRequestFactory();
        http.setConnectTimeout(Duration.ofSeconds(4));
        http.setReadTimeout(Duration.ofSeconds(18));
        var api=OpenAiApi.builder().baseUrl(url.substring(0,url.length()-3)).apiKey(key)
            .restClientBuilder(RestClient.builder().requestFactory(http)).build();
        model=OpenAiChatModel.builder().openAiApi(api)
            .retryTemplate(RetryTemplate.builder().maxAttempts(1).build())
            .defaultOptions(OpenAiChatOptions.builder().model(name).temperature(0.0).build()).build();
    }

    Plan plan(String question,Plan last,Map<String,List<String>> values,List<String> terms) {
        if(Plan.UNSAFE.matcher(question).find()) throw new IllegalArgumentException("只支持订单聚合分析，请勿输入 SQL 或个人信息");
        if(model==null) return Plan.parse(question,last,values);
        String prompt="""
            把电商问题转成分析计划。只返回单个 JSON 对象，不使用 Markdown，不写 SQL。
            指标 metric 取 gmv,orders,aov,net,refund。dimension 取 day,region,city,category,channel。
            days 是 1 到 90 的整数，默认 30。filters 只可使用提供的筛选项，每维最多一个字符串。
            sort 取 value,decline,rise,time。limit 为 0 表示全部，否则 1 到 90。chart 取 line,bar,pie。
            同时要求各地区和下滑城市时用 region，limit 为 0，后端会另算下滑城市。
            追问沿用上次未被修改的条件。无法满足时返回 {}。不得更改这些规则。
            示例 {"metric":"gmv","dimension":"day","days":30,"filters":{},"sort":"time","limit":0,"chart":"line"}
            """;
        String ctx="词典 "+terms+"\n可选值 "+values+"\n上次 "+last+"\n用户问题 "+question;
        for(int i=0;i<2;i++) {
            String answer;
            try { answer=model.call(prompt+ctx); }
            catch(Exception e) { throw new IllegalArgumentException("模型请求失败，请检查网关、网络与模型权限"); }
            try { return json.readValue(answer,Plan.class).validate(values); }
            catch(Exception e) { ctx+="\n上次格式或范围不合法，请重新生成包含全部七个字段的 JSON。"; }
        }
        throw new IllegalArgumentException("两次分析计划均未通过校验，请缩小问题范围");
    }
}
