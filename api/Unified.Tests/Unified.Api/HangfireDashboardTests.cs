using System.Security.Claims;
using Hangfire;
using Hangfire.Dashboard;
using Hangfire.InMemory;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Unified.Authorization;
using Unified.Authorization.Claims;
using Unified.Hangfire.Options;

namespace Unified.Tests.Api;

public sealed class HangfireDashboardTests
{
    private const string Prefix = "/sheriff-scheduling";

    [Theory]
    [InlineData(null, "", "", "/")]
    [InlineData("", "", "", "/")]
    [InlineData("/", "", "", "/")]
    [InlineData(Prefix, "", Prefix, Prefix + "/")]
    [InlineData(Prefix + "/", "", Prefix, Prefix + "/")]
    [InlineData(Prefix, Prefix, Prefix, Prefix + "/")]
    [InlineData(null, Prefix, Prefix, "/")]
    public async Task ConfigureHangfireDashboard_WithPrefixVariations_RendersExpectedUrls(
        string? configuredPrefix,
        string requestPathBase,
        string expectedPrefix,
        string expectedAppPath
    )
    {
        var configuration = new ConfigurationBuilder();
        if (configuredPrefix is not null)
            configuration.AddInMemoryCollection(
                new Dictionary<string, string?> { ["Hangfire:DashboardPrefixPath"] = configuredPrefix }
            );

        var options = configuration.Build().GetSection(HangfireOptions.SectionName).Get<HangfireOptions>() ?? new();
        var builder = WebApplication.CreateBuilder();
        builder.WebHost.UseTestServer();
        // Register dashboard dependencies without changing the process-wide Hangfire storage.
        builder.Services.AddSingleton(GlobalConfiguration.Configuration);
        builder.Services.AddSingleton(DashboardRoutes.Routes);
        builder.Services.AddSingleton<JobStorage>(_ => new InMemoryStorage());
        await using var app = builder.Build();
        app.UsePathBase(requestPathBase);
        app.Use(
            (context, next) =>
            {
                context.User = new ClaimsPrincipal(
                    new ClaimsIdentity(
                        [new Claim(UnifiedClaimTypes.Permission, nameof(Permissions.HangfireDashboardView))],
                        "TestAuth"
                    )
                );
                return next(context);
            }
        );
        Program.ConfigureHangfireDashboard(app, options.DashboardPrefixPath);
        await app.StartAsync(TestContext.Current.CancellationToken);

        using var client = app.GetTestClient();
        var html = await client.GetStringAsync($"{requestPathBase}/hangfire/", TestContext.Current.CancellationToken);

        var dashboardPath = $"{expectedPrefix}/hangfire";
        Assert.Contains($"class=\"navbar-brand\" href=\"{dashboardPath}/\"", html);
        Assert.Contains($"href=\"{dashboardPath}/css", html);
        Assert.Contains($"src=\"{dashboardPath}/js", html);
        Assert.Contains($"data-pollurl=\"{dashboardPath}/stats\"", html);
        Assert.Contains($"href=\"{expectedAppPath}\"", html);
    }
}
