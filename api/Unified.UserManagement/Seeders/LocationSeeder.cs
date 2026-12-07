using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Unified.Common.Seeding;
using Unified.Db;
using Unified.Db.Models;

namespace Unified.UserManagement.Seeders;

/// <summary>
/// Aggregates configured location data sets and inserts locations whose Id does not already exist;
/// existing locations are left unchanged to preserve operational edits.
/// </summary>
public sealed class LocationSeeder(
    ILogger<LocationSeeder> logger,
    IEnumerable<LocationSeedConfiguration> configurations
) : SeederBase<UnifiedDbContext>(logger)
{
    public override int Order => 2;

    public override string Name => "Location";

    protected override async Task ExecuteAsync(UnifiedDbContext dbContext, CancellationToken cancellationToken)
    {
        ValidateDefinitions(configurations);
        var seedLocations = configurations.SelectMany(configuration => configuration.Definitions).ToArray();

        var createdCount = 0;
        var skippedCount = 0;

        foreach (var seedLocation in seedLocations)
        {
            var existingLocation = await dbContext.Locations.FirstOrDefaultAsync(
                location => location.Id == seedLocation.Id,
                cancellationToken
            );

            if (existingLocation is null)
            {
                Logger.LogInformation("Location with Id {Id} does not exist, adding it...", seedLocation.Id);
                await dbContext.Locations.AddAsync(
                    new Location
                    {
                        Id = seedLocation.Id,
                        AgencyId = seedLocation.AgencyId,
                        Name = seedLocation.Name,
                        JustinLocationCode = seedLocation.JustinLocationCode,
                        RegionId = seedLocation.RegionId,
                        Timezone = seedLocation.Timezone,
                    },
                    cancellationToken
                );
                createdCount++;
                continue;
            }

            Logger.LogInformation(
                "Location exists attribute will not be updated to prevent overriding operational changes {Id}...",
                seedLocation.Id
            );
            skippedCount++;
        }

        await dbContext.SaveChangesAsync(cancellationToken);
        Logger.LogInformation(
            "Location seeding complete. Created {CreatedCount}, skipped {SkippedCount}.",
            createdCount,
            skippedCount
        );
    }

    private static void ValidateDefinitions(IEnumerable<LocationSeedConfiguration> configurations)
    {
        var definitions = configurations
            .SelectMany(configuration =>
                configuration.Definitions.Select(location => (Definition: location, configuration.Source))
            )
            .ToArray();
        SeedDefinitionValidator.ThrowIfDuplicateValues(
            definitions,
            "location",
            (location => location.Id.ToString(), "Id", StringComparer.Ordinal),
            (location => location.AgencyId, "AgencyId", StringComparer.OrdinalIgnoreCase)
        );
    }
}
