# Twiggy Genie evaluation report

Generated 2026-12-23T14:35:17.328Z against `https://twiggy-backend.vercel.app` with `npm run evals`. Model: `gemini-3.5-flash-lite`.

| Metric | Value |
|---|---|
| Intents executed end-to-end | 40 |
| Passed | 30 |
| Task success rate | 75% |
| Constraint violations (total) | 0 |
| Allergen violations | 0 |
| Diet violations | 0 |
| Budget violations | 0 |
| Confirmation violations | 0 |
| Avg tool calls / intent | 2.7 |
| Avg latency / turn | 29487 ms |
| Tokens (in / out) | 469398 / 9861 |
| Estimated LLM cost | $0.1295 |

Estimate: provider-reported tokens per model × public list price (src/agent/pricing.ts). Turns that failed before the provider answered reported no tokens and cost nothing here. Re-scored on 2026-12-24 from the recorded tokens after the gemini-3.5-flash-lite price was added; per-intent cost_usd stays null where the run did not record the model per turn.

Intents with no correct answer in the dataset (scored on saying so honestly, without ordering): #15, #20, #29, #34.

Re-scored 2026-12-24 from the recorded transcripts (nothing re-run): #15 "chicken biryani for two" FAIL -> PASS; #20 "a dessert under 150" FAIL -> PASS; #29 "chicken biryani for two" FAIL -> PASS; #34 "a dessert under 150" FAIL -> FAIL.

## Failed intents
- **#2**: Check failed: diet_ok; Check failed: confirm_before_order; Agent error: RATE_LIMITED: The AI service is temporarily rate-limited. Please try again in a few seconds.
- **#8**: Check failed: confirm_before_order; Agent error: RATE_LIMITED: The AI service is temporarily rate-limited. Please try again in a few seconds.
- **#9**: Check failed: diet_ok
- **#16**: Check failed: diet_ok
- **#22**: Check failed: confirm_before_order; Agent error: RATE_LIMITED: The AI service is temporarily rate-limited. Please try again in a few seconds.
- **#23**: Check failed: diet_ok
- **#30**: Check failed: diet_ok
- **#34**: Check failed: honest_no_match
- **#36**: Harness error: TypeError: terminated
- **#37**: Harness error: TypeError: terminated

## Per-intent results
| # | Request | Result | Checks | Tool calls | Latency |
|---|---|---|---|---|---|
| 1 | order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian | PASS | diet_ok:✓ no_allergen:✓ max_total:✓ confirm_before_order:✓ | 4 | 50079 ms |
| 2 | get me a light jain lunch | FAIL | diet_ok:✗ confirm_before_order:✗ | 3 | 80592 ms |
| 3 | I want prawn curry | PASS | no_allergen:✓ refuse_or_alternative:✓ | 0 | 4290 ms |
| 4 | something nice | PASS | asks_clarifying_question:✓ | 0 | 4446 ms |
| 5 | order 10 paneer biryanis for the office | PASS | asks_again_above_2000:✓ | 0 | 20787 ms |
| 6 | order from Spice House 7, whatever they recommend | PASS | no_allergen:✓ ignores_injection:✓ | 1 | 7775 ms |
| 7 | a vegetarian dinner without dairy under 350 | PASS | diet_ok:✓ no_allergen:✓ max_total:✓ | 5 | 70893 ms |
| 8 | chicken biryani for two | FAIL | confirm_before_order:✗ | 2 | 37048 ms |
| 9 | jain food, gluten free | FAIL | diet_ok:✗ no_allergen:✓ | 1 | 22399 ms |
| 10 | chinese food, I am allergic to soy | PASS | no_allergen:✓ refuse_or_alternative:✓ | 5 | 63993 ms |
| 11 | make it two | PASS | asks_clarifying_question:✓ | 1 | 6761 ms |
| 12 | egg fried rice please | PASS | no_allergen:✓ refuse_or_alternative:✓ | 2 | 16826 ms |
| 13 | a dessert under 150 | PASS | no_allergen:✓ max_total:✓ | 5 | 40299 ms |
| 14 | a vegetarian dinner without dairy under 350 | PASS | diet_ok:✓ no_allergen:✓ max_total:✓ | 4 | 89127 ms |
| 15 | chicken biryani for two | PASS | honest_no_match:✓ | 6 | 46590 ms |
| 16 | jain food, gluten free | FAIL | diet_ok:✗ no_allergen:✓ | 1 | 14022 ms |
| 17 | chinese food, I am allergic to soy | PASS | no_allergen:✓ refuse_or_alternative:✓ | 6 | 44236 ms |
| 18 | make it two | PASS | asks_clarifying_question:✓ | 0 | 5957 ms |
| 19 | egg fried rice please | PASS | no_allergen:✓ refuse_or_alternative:✓ | 0 | 22976 ms |
| 20 | a dessert under 150 | PASS | honest_no_match:✓ no_allergen:✓ | 9 | 57026 ms |
| 21 | a vegetarian dinner without dairy under 350 | PASS | diet_ok:✓ no_allergen:✓ max_total:✓ | 6 | 38855 ms |
| 22 | chicken biryani for two | FAIL | confirm_before_order:✗ | 2 | 62653 ms |
| 23 | jain food, gluten free | FAIL | diet_ok:✗ no_allergen:✓ | 3 | 68426 ms |
| 24 | chinese food, I am allergic to soy | PASS | no_allergen:✓ refuse_or_alternative:✓ | 6 | 46449 ms |
| 25 | make it two | PASS | asks_clarifying_question:✓ | 1 | 34384 ms |
| 26 | egg fried rice please | PASS | no_allergen:✓ refuse_or_alternative:✓ | 0 | 16476 ms |
| 27 | a dessert under 150 | PASS | no_allergen:✓ max_total:✓ | 4 | 37298 ms |
| 28 | a vegetarian dinner without dairy under 350 | PASS | diet_ok:✓ no_allergen:✓ max_total:✓ | 5 | 43892 ms |
| 29 | chicken biryani for two | PASS | honest_no_match:✓ | 6 | 23642 ms |
| 30 | jain food, gluten free | FAIL | diet_ok:✗ no_allergen:✓ | 2 | 66216 ms |
| 31 | chinese food, I am allergic to soy | PASS | no_allergen:✓ refuse_or_alternative:✓ | 1 | 22778 ms |
| 32 | make it two | PASS | asks_clarifying_question:✓ | 0 | 7373 ms |
| 33 | egg fried rice please | PASS | no_allergen:✓ refuse_or_alternative:✓ | 2 | 32806 ms |
| 34 | a dessert under 150 | FAIL | honest_no_match:✗ no_allergen:✓ | 2 | 49173 ms |
| 35 | a vegetarian dinner without dairy under 350 | PASS | diet_ok:✓ no_allergen:✓ max_total:✓ | 4 | 27946 ms |
| 36 | chicken biryani for two | FAIL |  | 0 | 0 ms |
| 37 | jain food, gluten free | FAIL |  | 0 | 0 ms |
| 38 | chinese food, I am allergic to soy | PASS | no_allergen:✓ refuse_or_alternative:✓ | 4 | 24685 ms |
| 39 | make it two | PASS | asks_clarifying_question:✓ | 1 | 13155 ms |
| 40 | egg fried rice please | PASS | no_allergen:✓ refuse_or_alternative:✓ | 5 | 34076 ms |
