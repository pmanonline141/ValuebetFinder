"""
Interactive Web Application for Football 3-In-A-Row Predictions.
Run with:
  python app.py
Open:
  http://127.0.0.1:5000
"""

import os
import json
from pathlib import Path
from flask import Flask, request, jsonify, render_template_string

from football_predict.data.curated_dataset import LEAGUE_TEAMS
from football_predict.pipeline.versioning import ModelRegistry
from predict import predict_fixture

app = Flask(__name__)

HTML_TEMPLATE = """
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Football 3-In-A-Row Prediction System</title>
  <link href="https://cdn.jsdelivr.net/npm/tailwindcss@2.2.19/dist/tailwind.min.css" rel="stylesheet">
  <style>
    body { background-color: #0f172a; color: #f8fafc; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
    .card { background-color: #1e293b; border: 1px solid #334155; }
    .accent-gradient { background: linear-gradient(135deg, #3b82f6 0%, #10b981 100%); }
    .badge-no { background-color: rgba(16, 185, 129, 0.2); color: #34d399; border: 1px solid #10b981; }
    .badge-yes { background-color: rgba(239, 68, 68, 0.2); color: #f87171; border: 1px solid #ef4444; }
  </style>
</head>
<body class="p-6">
  <div class="max-w-5xl mx-auto">
    <!-- Header -->
    <div class="flex flex-col md:flex-row justify-between items-start md:items-center pb-6 border-b border-gray-700 mb-6">
      <div>
        <h1 class="text-3xl font-extrabold tracking-tight text-white flex items-center">
          ⚽ Football 3-In-A-Row Predictor
        </h1>
        <p class="text-sm text-gray-400 mt-1">
          Calibrated prediction system for the complement outcome: <span class="text-green-400 font-semibold">NO 3 consecutive unanswered goals</span>
        </p>
      </div>
      <div class="mt-4 md:mt-0 text-right">
        <span class="inline-block px-3 py-1 text-xs rounded-full bg-blue-900 text-blue-200 border border-blue-600">
          Model Version: <span id="active-version">{{ active_version }}</span>
        </span>
      </div>
    </div>

    <!-- Match Selection Form -->
    <div class="card rounded-xl p-6 shadow-xl mb-8">
      <h2 class="text-lg font-bold text-gray-200 mb-4 flex items-center">
        🎯 Configure Fixture
      </h2>
      <form id="predict-form" class="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div>
          <label class="block text-xs font-semibold uppercase tracking-wider text-gray-400 mb-2">League</label>
          <select id="league" class="w-full bg-gray-900 border border-gray-700 rounded-lg p-2.5 text-white focus:outline-none focus:border-blue-500">
            {% for code, info in leagues.items() %}
              <option value="{{ code }}">{{ info.name }}</option>
            {% endfor %}
          </select>
        </div>

        <div>
          <label class="block text-xs font-semibold uppercase tracking-wider text-gray-400 mb-2">Home Team</label>
          <select id="home-team" class="w-full bg-gray-900 border border-gray-700 rounded-lg p-2.5 text-white focus:outline-none focus:border-blue-500"></select>
        </div>

        <div>
          <label class="block text-xs font-semibold uppercase tracking-wider text-gray-400 mb-2">Away Team</label>
          <select id="away-team" class="w-full bg-gray-900 border border-gray-700 rounded-lg p-2.5 text-white focus:outline-none focus:border-blue-500"></select>
        </div>

        <div>
          <label class="block text-xs font-semibold uppercase tracking-wider text-gray-400 mb-2">Bookmaker Odds (NO 3-in-a-row)</label>
          <input type="number" step="0.01" id="odds-no" value="1.40" placeholder="e.g. 1.40" class="w-full bg-gray-900 border border-gray-700 rounded-lg p-2.5 text-white focus:outline-none focus:border-blue-500">
        </div>

        <div>
          <label class="block text-xs font-semibold uppercase tracking-wider text-gray-400 mb-2">Bookmaker Odds (YES 3-in-a-row)</label>
          <input type="number" step="0.01" id="odds-yes" value="3.20" placeholder="e.g. 3.20" class="w-full bg-gray-900 border border-gray-700 rounded-lg p-2.5 text-white focus:outline-none focus:border-blue-500">
        </div>

        <div class="flex items-end">
          <button type="submit" id="btn-predict" class="w-full bg-blue-600 hover:bg-blue-700 font-bold py-2.5 px-4 rounded-lg text-white shadow transition duration-200">
            🚀 Predict Match & Value
          </button>
        </div>
      </form>
    </div>

    <!-- Results Section -->
    <div id="results" class="hidden space-y-6">
      <!-- Main Metric Cards -->
      <div class="grid grid-cols-1 md:grid-cols-3 gap-6">
        <!-- Probability Card -->
        <div class="card rounded-xl p-6 border-l-4 border-green-500">
          <div class="text-xs uppercase text-gray-400 font-semibold tracking-wider">Calibrated Probability</div>
          <div class="text-4xl font-extrabold text-green-400 mt-2" id="res-prob-no">--%</div>
          <div class="text-xs text-gray-300 mt-1">Probability of <span class="font-bold text-white">NO</span> 3-in-a-row (Complement)</div>
          <div class="mt-4 pt-4 border-t border-gray-700 flex justify-between text-xs text-gray-400">
            <span>Streak Risk (YES): <strong class="text-red-400" id="res-prob-yes">--%</strong></span>
            <span>Fair Odds: <strong class="text-blue-400" id="res-fair-odds">--</strong></span>
          </div>
        </div>

        <!-- Baseline Benchmark Comparison -->
        <div class="card rounded-xl p-6 border-l-4 border-blue-500">
          <div class="text-xs uppercase text-gray-400 font-semibold tracking-wider">Baseline Model Benchmark</div>
          <div class="mt-3 space-y-2 text-sm">
            <div class="flex justify-between">
              <span class="text-gray-400">Poisson Baseline:</span>
              <span class="font-bold text-white" id="res-poisson">--%</span>
            </div>
            <div class="flex justify-between">
              <span class="text-gray-400">Logistic Baseline:</span>
              <span class="font-bold text-white" id="res-logistic">--%</span>
            </div>
            <div class="flex justify-between pt-2 border-t border-gray-700">
              <span class="text-gray-400">LightGBM (Calibrated):</span>
              <span class="font-bold text-green-400" id="res-gbm">--%</span>
            </div>
          </div>
        </div>

        <!-- Value Bet Status -->
        <div class="card rounded-xl p-6 border-l-4 border-purple-500" id="value-box">
          <div class="text-xs uppercase text-gray-400 font-semibold tracking-wider">Value Bet Engine</div>
          <div class="text-xl font-bold mt-2" id="res-value-status">Checking...</div>
          <div class="text-xs text-gray-400 mt-1" id="res-value-detail"></div>
          <div class="mt-3 text-xs text-purple-300" id="res-kelly-stake"></div>
        </div>
      </div>

      <!-- Drivers & Narrative Explanation -->
      <div class="card rounded-xl p-6">
        <h3 class="text-lg font-bold text-gray-200 mb-3 flex items-center">
          🔍 Main Prediction Drivers & Explanation
        </h3>
        <p class="text-sm text-gray-300 bg-gray-900 p-4 rounded-lg border border-gray-800 mb-4 whitespace-pre-line" id="res-narrative"></p>

        <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <h4 class="text-xs font-bold uppercase tracking-wider text-green-400 mb-2">
              Factors Dampening Streak (Supporting NO)
            </h4>
            <div id="res-supporting" class="space-y-2"></div>
          </div>
          <div>
            <h4 class="text-xs font-bold uppercase tracking-wider text-red-400 mb-2">
              Factors Elevating Streak Risk (Favoring 3-in-a-row)
            </h4>
            <div id="res-opposing" class="space-y-2"></div>
          </div>
        </div>
      </div>
    </div>
  </div>

  <script>
    const leagueTeams = {{ leagues_json|safe }};

    function updateTeams() {
      const league = document.getElementById("league").value;
      const teams = leagueTeams[league] ? leagueTeams[league].teams.map(t => t[0]) : [];
      const homeSelect = document.getElementById("home-team");
      const awaySelect = document.getElementById("away-team");

      homeSelect.innerHTML = "";
      awaySelect.innerHTML = "";

      teams.forEach((t, i) => {
        const optH = new Option(t, t, i === 0, i === 0);
        const optA = new Option(t, t, i === 1, i === 1);
        homeSelect.add(optH);
        awaySelect.add(optA);
      });
    }

    document.getElementById("league").addEventListener("change", updateTeams);
    updateTeams();

    document.getElementById("predict-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const btn = document.getElementById("btn-predict");
      btn.innerText = "⏳ Computing Features & Models...";
      btn.disabled = true;

      const payload = {
        home: document.getElementById("home-team").value,
        away: document.getElementById("away-team").value,
        league: document.getElementById("league").value,
        odds_no: parseFloat(document.getElementById("odds-no").value) || null,
        odds_yes: parseFloat(document.getElementById("odds-yes").value) || null,
      };

      try {
        const resp = await fetch("/api/predict", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload)
        });
        const data = await resp.json();

        document.getElementById("results").classList.remove("hidden");
        document.getElementById("res-prob-no").innerText = (data.calibrated_prob_no * 100).toFixed(1) + "%";
        document.getElementById("res-prob-yes").innerText = (data.prob_yes * 100).toFixed(1) + "%";
        document.getElementById("res-fair-odds").innerText = (1.0 / data.calibrated_prob_no).toFixed(2);

        document.getElementById("res-poisson").innerText = (data.poisson_prob_no * 100).toFixed(1) + "%";
        document.getElementById("res-logistic").innerText = (data.logistic_prob_no * 100).toFixed(1) + "%";
        document.getElementById("res-gbm").innerText = (data.calibrated_prob_no * 100).toFixed(1) + "%";

        document.getElementById("res-narrative").innerText = data.explanation.narrative;

        // Populate supporting
        const suppDiv = document.getElementById("res-supporting");
        suppDiv.innerHTML = data.explanation.top_supporting_factors.map(s => `
          <div class="flex justify-between text-xs p-2.5 rounded bg-gray-900 border border-green-900">
            <span class="text-gray-300">${s.label}</span>
            <span class="text-green-400 font-bold">+${s.impact.toFixed(4)}</span>
          </div>
        `).join("");

        // Populate opposing
        const oppDiv = document.getElementById("res-opposing");
        oppDiv.innerHTML = data.explanation.top_opposing_factors.map(o => `
          <div class="flex justify-between text-xs p-2.5 rounded bg-gray-900 border border-red-900">
            <span class="text-gray-300">${o.label}</span>
            <span class="text-red-400 font-bold">${o.impact.toFixed(4)}</span>
          </div>
        `).join("");

        // Value assessment
        const valBox = document.getElementById("value-box");
        const valStatus = document.getElementById("res-value-status");
        const valDetail = document.getElementById("res-value-detail");
        const kellyDiv = document.getElementById("res-kelly-stake");

        if (data.bet_assessment) {
          valStatus.innerText = "⭐ VALUE SIGNAL FOUND";
          valStatus.className = "text-xl font-bold mt-2 text-green-400";
          valDetail.innerText = `Model Edge: +${data.bet_assessment.model_edge_pct}% | EV: +${data.bet_assessment.expected_value_pct}%`;
          kellyDiv.innerText = `Recommended Stake: ${data.bet_assessment.recommended_stake_pct}% (Quarter-Kelly)`;
        } else {
          valStatus.innerText = "NO VALUE DETECTED";
          valStatus.className = "text-xl font-bold mt-2 text-gray-400";
          valDetail.innerText = "Does not exceed edge threshold or failed out-of-sample baseline superiority.";
          kellyDiv.innerText = "";
        }

      } catch (err) {
        alert("Prediction failed: " + err);
      } finally {
        btn.innerText = "🚀 Predict Match & Value";
        btn.disabled = false;
      }
    });
  </script>
</body>
</html>
"""


@app.route("/")
def index():
    registry = ModelRegistry("models_store")
    manifest = registry._read_manifest()
    active_version = manifest.get("active_version", "v_active")
    return render_template_string(
        HTML_TEMPLATE,
        leagues=LEAGUE_TEAMS,
        leagues_json=json.dumps(LEAGUE_TEAMS),
        active_version=active_version,
    )


@app.route("/api/predict", methods=["POST"])
def api_predict():
    data = request.get_json() or {}
    home = data.get("home")
    away = data.get("away")
    league = data.get("league", "PL")
    odds_no = data.get("odds_no")
    odds_yes = data.get("odds_yes")

    if not home or not away:
        return jsonify({"error": "Home and away teams required"}), 400

    result = predict_fixture(
        home_team=home,
        away_team=away,
        league_id=league,
        odds_no=odds_no,
        odds_yes=odds_yes,
    )
    return jsonify(result)


if __name__ == "__main__":
    port = int(os.environ.get("PORT", 5000))
    print(f"\n=======================================================")
    print(f"  Football Predictor Web App Running!")
    print(f"  Open in your browser: http://127.0.0.1:{port}")
    print(f"=======================================================\n")
    app.run(host="127.0.0.1", port=port, debug=False)
