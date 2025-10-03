#include "httplib.h"
#include "nlohmann/json.hpp"

#include <iostream>
#include <fstream>
#include <sstream>
#include <string>
#include <filesystem>
#include <ctime>
#include <iomanip>
#include <algorithm>

using json = nlohmann::json;
namespace fs = std::filesystem;
using namespace httplib;

// Base dir = current working dir
static std::string baseDir = fs::current_path().string();

// ------------------- Utility Functions -------------------
std::string now_iso() {
    std::time_t t = std::time(nullptr);
    std::tm tm{};
#ifdef _WIN32
    localtime_s(&tm, &t);
#else
    localtime_r(&t, &tm);
#endif
    char buf[20];
    std::strftime(buf, sizeof(buf), "%Y-%m-%d %H:%M:%S", &tm);
    return std::string(buf);
}

std::string readFile(const std::string &path) {
    std::ifstream ifs(path, std::ios::binary);
    if (!ifs) return "";
    std::ostringstream ss;
    ss << ifs.rdbuf();
    return ss.str();
}

std::string contentTypeFromPath(const std::string &path) {
    auto ext = fs::path(path).extension().string();
    std::transform(ext.begin(), ext.end(), ext.begin(), ::tolower);
    if (ext == ".html") return "text/html";
    if (ext == ".css") return "text/css";
    if (ext == ".js") return "application/javascript";
    if (ext == ".json") return "application/json";
    if (ext == ".png") return "image/png";
    if (ext == ".jpg" || ext == ".jpeg") return "image/jpeg";
    if (ext == ".svg") return "image/svg+xml";
    if (ext == ".webp") return "image/webp";
    return "application/octet-stream";
}

bool writeJsonAtomic(const std::string &path, const json &j) {
    try {
        std::string tmp = path + ".tmp";
        std::ofstream ofs(tmp, std::ios::trunc);
        if (!ofs) return false;
        ofs << std::setw(4) << j;
        ofs.close();
        if (fs::exists(path)) fs::remove(path);
        fs::rename(tmp, path);
        return true;
    } catch (...) {
        return false;
    }
}

bool ensureDataScaffold() {
    std::string path = baseDir + "/data.json";
    if (!fs::exists(path)) {
        json db;
        db["admins"] = json::object();
        db["tenants"] = json::object();
        return writeJsonAtomic(path, db);
    }
    return true;
}

// ------------------- MAIN SERVER -------------------
int main() {
    Server svr;

    // --------- POST /login ---------
    svr.Post("/login", [&](const Request &req, Response &res) {
        try {
            if (!ensureDataScaffold()) {
                res.status = 500;
                res.set_content("Failed to init data.json", "text/plain");
                return;
            }

            auto body = json::parse(req.body);
            std::string username = body.value("username", "");
            std::string password = body.value("password", "");

            auto dbs = readFile(baseDir + "/data.json");
            auto db = dbs.empty() ? json::object() : json::parse(dbs);

            if (db.contains("admins") && db["admins"].contains(username) &&
                db["admins"][username].value("password", "") == password) {
                db["admins"][username]["lastLogin"] = now_iso();
                writeJsonAtomic(baseDir + "/data.json", db);
                res.set_content(json({{"role", "admin"}, {"username", username}}).dump(), "application/json");
                return;
            }

            if (db.contains("tenants") && db["tenants"].contains(username) &&
                db["tenants"][username].value("password", "") == password) {
                db["tenants"][username]["lastLogin"] = now_iso();
                writeJsonAtomic(baseDir + "/data.json", db);
                res.set_content(json({{"role", "tenant"}, {"username", username}}).dump(), "application/json");
                return;
            }

            res.status = 401;
            res.set_content("Invalid credentials", "text/plain");

        } catch (const std::exception &e) {
            res.status = 400;
            res.set_content(std::string("Bad request: ") + e.what(), "text/plain");
        }
    });

    // --------- POST /signup ---------
    svr.Post("/signup", [&](const Request &req, Response &res) {
        try {
            if (!ensureDataScaffold()) {
                res.status = 500;
                res.set_content("Failed to init data.json", "text/plain");
                return;
            }

            auto body = json::parse(req.body);
            std::string name = body.value("name", "");
            std::string username = body.value("username", "");
            std::string password = body.value("password", "");

            if (name.empty() || username.empty() || password.empty()) {
                res.status = 400;
                res.set_content("Missing name/username/password", "text/plain");
                return;
            }

            auto dbs = readFile(baseDir + "/data.json");
            auto db = dbs.empty() ? json::object() : json::parse(dbs);

            if (!db.contains("tenants")) db["tenants"] = json::object();

            if (db["tenants"].contains(username)) {
                res.status = 409;
                res.set_content("Username already exists", "text/plain");
                return;
            }

            json newTenant;
            newTenant["name"] = name;
            newTenant["password"] = password;
            newTenant["rentDue"] = 0.0;
            newTenant["lateFee"] = 0.0;
            newTenant["paymentHistory"] = json::array();

            db["tenants"][username] = newTenant;

            if (!writeJsonAtomic(baseDir + "/data.json", db)) {
                res.status = 500;
                res.set_content("Failed to save data.json", "text/plain");
                return;
            }

            res.set_content(json({{"status", "ok"}, {"username", username}}).dump(), "application/json");

        } catch (const std::exception &e) {
            res.status = 400;
            res.set_content(std::string("Error: ") + e.what(), "text/plain");
        }
    });

    // --------- GET /api/houses ---------
    svr.Get("/api/houses", [&](const Request &req, Response &res) {
        try {
            std::string path = baseDir + "/houses.json";
            if (!fs::exists(path)) {
                res.status = 404;
                res.set_content("houses.json not found", "text/plain");
                return;
            }

            auto txt = readFile(path);
            if (txt.empty()) {
                res.status = 500;
                res.set_content("houses.json is empty", "text/plain");
                return;
            }

            auto db = json::parse(txt);
            json houses = db.value("houses", json::array());

            std::string query;
            if (req.has_param("query")) query = req.get_param_value("query");
            if (!query.empty()) {
                std::transform(query.begin(), query.end(), query.begin(), ::tolower);
                json filtered = json::array();
                for (auto &h : houses) {
                    std::string combined = (h.value("title", "") + " " + h.value("location", ""));
                    std::transform(combined.begin(), combined.end(), combined.begin(), ::tolower);
                    if (combined.find(query) != std::string::npos) filtered.push_back(h);
                }
                res.set_content(filtered.dump(), "application/json");
            } else {
                res.set_content(houses.dump(), "application/json");
            }

        } catch (const std::exception &e) {
            res.status = 500;
            res.set_content(std::string("Error reading houses.json: ") + e.what(), "text/plain");
        }
    });

    // --------- GET /api/tenant/:id ---------
    svr.Get(R"(/api/tenant/(\w+))", [&](const Request &req, Response &res) {
        try {
            std::string tenant = req.matches[1];
            if (!ensureDataScaffold()) {
                res.status = 500;
                res.set_content("Failed to init data.json", "text/plain");
                return;
            }

            auto dbs = readFile(baseDir + "/data.json");
            auto db = dbs.empty() ? json::object() : json::parse(dbs);

            if (!db.contains("tenants") || !db["tenants"].contains(tenant)) {
                res.status = 404;
                res.set_content("Tenant not found", "text/plain");
                return;
            }

            res.set_content(db["tenants"][tenant].dump(), "application/json");

        } catch (...) {
            res.status = 500;
            res.set_content("Unexpected error", "text/plain");
        }
    });

    // --------- STATIC FILES ---------
    svr.Get(R"(/(.*))", [&](const Request &req, Response &res) {
        std::string reqPath = req.path;
        if (reqPath == "/") reqPath = "/index.html";
        std::string filePath = baseDir + reqPath;
        if (fs::exists(filePath) && fs::is_regular_file(filePath)) {
            res.set_content(readFile(filePath), contentTypeFromPath(filePath).c_str());
        } else {
            res.status = 404;
            res.set_content("404 File Not Found", "text/plain");
        }
    });

    std::cout << "Server running on http://localhost:8080\n";
    svr.listen("localhost", 8080);
}