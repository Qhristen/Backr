import Anthropic from "@anthropic-ai/sdk";
import { Injectable, Logger } from "@nestjs/common";
import { config } from "./config.js";

@Injectable()
export class AiService {
  private readonly log = new Logger("AI");
  private readonly client = config.ai.enabled ? new Anthropic() : null;

  async commitmentQuestion(goal: string, target: number, unit: string, deadline: number): Promise<string | null> {
    if (!this.client) return null;
    try {
      const response = await this.client.messages.create({
        model: config.ai.model,
        max_tokens: 120,
        system: "Rewrite the user's measurable personal goal as one neutral yes/no prediction question. Keep the numeric target, unit, and deadline exactly. Return only the question. Do not add facts or advice.",
        messages: [{ role: "user", content: JSON.stringify({ goal, target, unit, deadline: new Date(deadline).toISOString() }) }],
      });
      const block = response.content.find((item) => item.type === "text");
      const question = block?.type === "text" ? block.text.trim().replace(/\s+/g, " ") : "";
      return question.length >= 20 && question.length <= 220 && question.endsWith("?") && question.toLowerCase().startsWith("will ") && question.includes(String(target)) && question.toLowerCase().includes(unit.toLowerCase()) && question.includes(String(new Date(deadline).getUTCFullYear())) ? question : null;
    } catch (error) {
      this.log.warn(`Commitment draft failed: ${(error as Error).message}`);
      return null;
    }
  }

  async assessCommitment(goal: string, target: number, unit: string, evidenceRule: string, proof: string): Promise<{ verdict: "YES" | "NO" | "INCONCLUSIVE"; reason: string; confidence: number }> {
    if (!this.client) return { verdict: "INCONCLUSIVE", reason: "No AI review configured. A reviewer must check the proof.", confidence: 0 };
    try {
      const response = await this.client.messages.create({
        model: config.ai.model,
        max_tokens: 220,
        system: "Assess only the supplied text against the measurable target. Links and files have not been opened. Return JSON with verdict YES, NO, or INCONCLUSIVE; reason under 180 characters; and confidence 0..0.5. Do not claim that evidence was independently verified. Prefer INCONCLUSIVE when proof is weak.",
        messages: [{ role: "user", content: JSON.stringify({ goal, target, unit, evidenceRule, proof }) }],
      });
      const block = response.content.find((item) => item.type === "text");
      const parsed = JSON.parse(block?.type === "text" ? block.text.replace(/^```(?:json)?\s*|\s*```$/g, "") : "{}") as Record<string, unknown>;
      const verdict = parsed.verdict === "YES" || parsed.verdict === "NO" ? parsed.verdict : "INCONCLUSIVE";
      return { verdict, reason: String(parsed.reason ?? "Evidence needs human review.").slice(0, 180), confidence: Math.min(0.5, Math.max(0, Number(parsed.confidence) || 0)) };
    } catch (error) {
      this.log.warn(`Commitment assessment failed: ${(error as Error).message}`);
      return { verdict: "INCONCLUSIVE", reason: "AI review failed. A reviewer must check the proof.", confidence: 0 };
    }
  }
}
